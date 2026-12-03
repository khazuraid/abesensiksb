import type { db as database } from "@adms/database";
import * as schema from "@adms/database";
import { CronJob } from "cron";
import { and, between, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
import {
	type AttendanceLogPoint,
	buildDailyReportSummary,
	computeShiftClockInReminderWindow,
	computeShiftClockOutReminderWindow,
	getCandidateShiftsForDate,
	parseTimeMinutes,
	selectBestShiftForDay,
	wibDayRange,
	wibTimeStr,
} from "./attendance-rules.js";
import type { OpenWaClient } from "./openwa.js";
import { escapeTelegramHtml, type TelegramBot } from "./telegram.js";

type Db = typeof database;
type Logger = Pick<Console, "error" | "info">;

export const workerCronSchedules = {
	missingClockInReminder: "*/5 * * * *",
	dailyReport: "30 17 * * *",
	missingClockOut: "*/5 * * * *",
	anomalousCheckin: "0 0,1,2,3,4 * * *",
	deviceDowntime: "*/10 * * * *",
	deviceCapacity: "0 12 * * *",
} as const;

export class WorkerCron {
	private jobs: CronJob[] = [];
	private running = new Set<() => Promise<void>>();

	constructor(
		private db: Db,
		private telegram: TelegramBot,
		private logger: Logger = console,
		private openwa?: OpenWaClient,
	) {}

	start() {
		const tasks: [string, () => Promise<void>][] = [
			[
				workerCronSchedules.missingClockInReminder,
				() => this.missingClockInReminder(),
			],
			[workerCronSchedules.dailyReport, () => this.dailyReport()],
			[workerCronSchedules.missingClockOut, () => this.missingClockOut()],
			[workerCronSchedules.anomalousCheckin, () => this.anomalousCheckin()],
			[workerCronSchedules.deviceDowntime, () => this.deviceDowntime()],
			[workerCronSchedules.deviceCapacity, () => this.deviceCapacity()],
		];
		this.jobs = tasks.map(([cronTime, task]) =>
			CronJob.from({
				cronTime,
				timeZone: "Asia/Jakarta",
				start: true,
				onTick: () => void this.run(task),
			}),
		);
		void this.catchUp();
	}

	private async catchUp() {
		await this.run(() => this.deviceCapacity());
	}

	stop() {
		for (const job of this.jobs) job.stop();
	}

	private async run(task: () => Promise<void>) {
		if (this.running.has(task)) return;
		this.running.add(task);
		try {
			await this.telegram.refreshSettings(true);
			await this.openwa?.refreshSettings(true);
			void this.openwa?.ensureWebhookRegistered(false).catch(() => undefined);
			await task();
		} catch (error) {
			this.logger.error(`Worker cron failed: ${(error as Error).message}`);
		} finally {
			this.running.delete(task);
		}
	}

	private async once(
		jobName: string,
		periodKey: string,
		task: () => Promise<void>,
	) {
		const now = new Date();
		const [claimed] = await this.db
			.insert(schema.workerCronRuns)
			.values({ jobName, periodKey, status: "RUNNING", startedAt: now })
			.onConflictDoUpdate({
				target: [
					schema.workerCronRuns.jobName,
					schema.workerCronRuns.periodKey,
				],
				set: { status: "RUNNING", startedAt: now, completedAt: null },
				setWhere: and(
					eq(schema.workerCronRuns.status, "RUNNING"),
					lt(
						schema.workerCronRuns.startedAt,
						new Date(now.getTime() - 30 * 60_000),
					),
				),
			})
			.returning({ jobName: schema.workerCronRuns.jobName });
		if (!claimed) return;
		try {
			await task();
			await this.db
				.update(schema.workerCronRuns)
				.set({ status: "COMPLETED", completedAt: new Date() })
				.where(
					and(
						eq(schema.workerCronRuns.jobName, jobName),
						eq(schema.workerCronRuns.periodKey, periodKey),
					),
				);
		} catch (error) {
			await this.db
				.delete(schema.workerCronRuns)
				.where(
					and(
						eq(schema.workerCronRuns.jobName, jobName),
						eq(schema.workerCronRuns.periodKey, periodKey),
					),
				);
			throw error;
		}
	}

	private periodKey(includeHour = false) {
		const now = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Jakarta",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			hourCycle: "h23",
		}).formatToParts(new Date());
		const part = (type: Intl.DateTimeFormatPartTypes) =>
			now.find((value) => value.type === type)?.value ?? "";
		const date = `${part("year")}-${part("month")}-${part("day")}`;
		return includeHour ? `${date}:${part("hour")}` : date;
	}

	private async missingClockInReminder() {
		await this.doMissingClockInReminder();
	}

	async doMissingClockInReminder(now = new Date()) {
		const { dateStr, start, end } = wibDayRange(now);
		const nowMinutes = parseTimeMinutes(wibTimeStr(now));
		const waSettings = this.openwa?.getSettings();
		const reminderTime = waSettings?.reminderTime ?? "08:00";

		const [holiday] = await this.db
			.select({ id: schema.holidays.id })
			.from(schema.holidays)
			.where(eq(schema.holidays.date, dateStr))
			.limit(1);
		if (holiday) return { skipped: "holiday", reminded: 0 };

		const [activeEmployees, allShifts, assignments, todayLogs, approvedLeaves] =
			await Promise.all([
				this.db
					.select({
						id: schema.employees.id,
						name: schema.employees.name,
						shiftIds: schema.employees.shiftIds,
						whatsappPhone: schema.employees.whatsappPhone,
					})
					.from(schema.employees)
					.where(eq(schema.employees.isActive, true)),
				this.db
					.select()
					.from(schema.shifts)
					.where(eq(schema.shifts.isActive, true)),
				this.db.select().from(schema.employeeShiftAssignments),
				this.db
					.select({
						id: schema.attendanceLogs.id,
						employeeId: schema.attendanceLogs.employeeId,
						timestamp: schema.attendanceLogs.timestamp,
						type: schema.attendanceLogs.type,
						status: schema.attendanceLogs.status,
					})
					.from(schema.attendanceLogs)
					.where(between(schema.attendanceLogs.timestamp, start, end)),
				this.db
					.select({ employeeId: schema.leaves.employeeId })
					.from(schema.leaves)
					.where(
						and(
							eq(schema.leaves.status, "APPROVED"),
							lte(schema.leaves.startDate, dateStr),
							gte(schema.leaves.endDate, dateStr),
						),
					),
			]);

		const logsByEmployee = new Map<number, AttendanceLogPoint[]>();
		for (const log of todayLogs) {
			const list = logsByEmployee.get(log.employeeId) ?? [];
			list.push(log);
			logsByEmployee.set(log.employeeId, list);
		}
		const leaveIds = new Set(approvedLeaves.map((l) => l.employeeId));

		const missingByShift = new Map<
			number,
			{
				shift: {
					id: number;
					name: string;
					startTime: string;
					endTime: string;
				};
				employees: Array<{
					name: string;
					whatsappPhone: string | null;
				}>;
			}
		>();

		for (const emp of activeEmployees) {
			if (leaveIds.has(emp.id)) continue;
			const candidateShifts = getCandidateShiftsForDate(
				emp.id,
				emp.shiftIds,
				assignments,
				allShifts,
				dateStr,
			);
			if (!candidateShifts.length) continue;

			const empLogs = logsByEmployee.get(emp.id) ?? [];
			const { shift, inLog, outLog } = selectBestShiftForDay(
				empLogs,
				candidateShifts,
			);
			if (!shift || inLog || outLog) continue;

			const { triggerMinutes, cutoffMinutes } =
				computeShiftClockInReminderWindow(shift, reminderTime);
			if (nowMinutes < triggerMinutes || nowMinutes >= cutoffMinutes) {
				continue;
			}

			const group = missingByShift.get(shift.id) ?? {
				shift: {
					id: shift.id,
					name: shift.name,
					startTime: shift.startTime,
					endTime: shift.endTime,
				},
				employees: [],
			};
			group.employees.push({
				name: emp.name,
				whatsappPhone: emp.whatsappPhone,
			});
			missingByShift.set(shift.id, group);
		}

		if (!missingByShift.size) return { reminded: 0, personalSent: 0 };

		let totalReminded = 0;
		let totalPersonalSent = 0;

		for (const [shiftId, group] of missingByShift) {
			await this.once(
				"missing-clock-in",
				`${dateStr}:shift:${shiftId}`,
				async () => {
					const waCfg = this.openwa?.getSettings();
					if (this.openwa && waCfg?.enabled && waCfg.notifyMissingClockIn) {
						for (const [idx, emp] of group.employees.entries()) {
							if (!emp.whatsappPhone) continue;
							try {
								const sent = await this.openwa.sendMissingClockInReminder(
									emp,
									group.shift,
									dateStr,
									idx,
								);
								if (sent) totalPersonalSent++;
							} catch (error) {
								this.logger.error(
									`OpenWA missing clock-in reminder failed for ${emp.name}: ${(error as Error).message}`,
								);
							}
						}
						const listLines = group.employees
							.slice(0, 30)
							.map((emp) => `• ${emp.name}`)
							.join("\n");
						const extra =
							group.employees.length > 30
								? `\n...dan ${group.employees.length - 30} lainnya`
								: "";
						await this.openwa
							.sendGroupNotification(
								`⏰ *Pengingat Belum Absen Masuk (${dateStr})*\n📅 Shift: *${group.shift.name}* (${group.shift.startTime.slice(0, 5)}–${group.shift.endTime.slice(0, 5)} WIB)\n━━━━━━━━━━━━━━━━━━━━\nTotal belum absen: *${group.employees.length}* pegawai\n${listLines}${extra}`,
							)
							.catch((error) =>
								this.logger.error(
									`OpenWA missing clock-in group summary failed: ${(error as Error).message}`,
								),
							);
					}

					const tgLines = group.employees
						.slice(0, 30)
						.map((emp) => `• ${escapeTelegramHtml(emp.name)}`)
						.join("\n");
					await this.telegram
						.sendNotification(
							`<b>⏰ Pengingat Belum Absen Masuk (${dateStr})</b>\n📅 Shift: <b>${escapeTelegramHtml(group.shift.name)}</b> (${group.shift.startTime.slice(0, 5)}–${group.shift.endTime.slice(0, 5)} WIB)\nTotal belum absen: <b>${group.employees.length}</b> pegawai\n${tgLines}`,
						)
						.catch(() => undefined);
					totalReminded += group.employees.length;
				},
			);
		}

		return { reminded: totalReminded, personalSent: totalPersonalSent };
	}

	private async dailyReport() {
		return this.once("daily-report", this.periodKey(), () =>
			this.doDailyReport(),
		);
	}

	private async doDailyReport() {
		const { dateStr, start, end } = wibDayRange();
		const [
			activeEmployees,
			allShifts,
			assignments,
			todayLogs,
			approvedLeaves,
			[holiday],
		] = await Promise.all([
			this.db
				.select({
					id: schema.employees.id,
					shiftIds: schema.employees.shiftIds,
				})
				.from(schema.employees)
				.where(eq(schema.employees.isActive, true)),
			this.db
				.select()
				.from(schema.shifts)
				.where(eq(schema.shifts.isActive, true)),
			this.db.select().from(schema.employeeShiftAssignments),
			this.db
				.select({
					id: schema.attendanceLogs.id,
					employeeId: schema.attendanceLogs.employeeId,
					timestamp: schema.attendanceLogs.timestamp,
					type: schema.attendanceLogs.type,
					status: schema.attendanceLogs.status,
				})
				.from(schema.attendanceLogs)
				.where(between(schema.attendanceLogs.timestamp, start, end)),
			this.db
				.select({
					employeeId: schema.leaves.employeeId,
					type: schema.leaves.type,
					startDate: schema.leaves.startDate,
					endDate: schema.leaves.endDate,
					status: schema.leaves.status,
				})
				.from(schema.leaves)
				.where(
					and(
						eq(schema.leaves.status, "APPROVED"),
						lte(schema.leaves.startDate, dateStr),
						gte(schema.leaves.endDate, dateStr),
					),
				),
			this.db
				.select({ name: schema.holidays.name })
				.from(schema.holidays)
				.where(eq(schema.holidays.date, dateStr))
				.limit(1),
		]);

		const summary = buildDailyReportSummary({
			dateStr,
			holidayName: holiday?.name ?? null,
			employees: activeEmployees,
			assignments,
			allShifts,
			todayLogs,
			approvedLeaves,
		});

		const tgHoliday = summary.holidayName
			? `\n🗓️ Hari Libur: <b>${escapeTelegramHtml(summary.holidayName)}</b>`
			: "";
		const tgOff =
			summary.offSchedule > 0 && !summary.holidayName
				? `\n🛌 Libur/Off Shift: <b>${summary.offSchedule}</b>`
				: "";

		await this.telegram
			.sendNotification(
				`<b>📋 [AUTO-REPORT] Rekapitulasi Akhir Hari (${dateStr})</b>${tgHoliday}\n━━━━━━━━━━━━━━━━━━━━━\n👥 Pegawai Terjadwal: <b>${summary.scheduled}/${summary.totalActive}</b>\n✅ Hadir: <b>${summary.present}</b> (Tepat: ${summary.onTime}, Terlambat: ${summary.late}, Pulang Cepat: ${summary.earlyOut})\n🏖️ Cuti / Izin: <b>${summary.leave}</b>\n❌ Tidak Hadir: <b>${summary.absent}</b>\n⚠️ Belum Absen Pulang: <b>${summary.missingClockOut}</b>${tgOff}`,
			)
			.catch((error) =>
				this.logger.error(
					`Telegram dailyReport failed: ${(error as Error).message}`,
				),
			);

		if (this.openwa?.getSettings().notifyDailyReport) {
			const waHoliday = summary.holidayName
				? `\n🗓️ Hari Libur: *${summary.holidayName}*`
				: "";
			const waOff =
				summary.offSchedule > 0 && !summary.holidayName
					? `\n🛌 Libur/Off Shift: *${summary.offSchedule}*`
					: "";
			await this.openwa
				.sendGroupNotification(
					`📋 *[AUTO-REPORT] Rekapitulasi Akhir Hari (${dateStr})*${waHoliday}\n━━━━━━━━━━━━━━━━━━━━\n👥 Pegawai Terjadwal: *${summary.scheduled}/${summary.totalActive}*\n✅ Hadir: *${summary.present}* (Tepat: ${summary.onTime}, Terlambat: ${summary.late}, Pulang Cepat: ${summary.earlyOut})\n🏖️ Cuti / Izin: *${summary.leave}*\n❌ Tidak Hadir: *${summary.absent}*\n⚠️ Belum Absen Pulang: *${summary.missingClockOut}*${waOff}`,
				)
				.catch((error) =>
					this.logger.error(
						`OpenWA dailyReport failed: ${(error as Error).message}`,
					),
				);
		}
	}

	private async missingClockOut() {
		await this.doMissingClockOut();
	}

	async doMissingClockOut(now = new Date()) {
		const { dateStr, start, end } = wibDayRange(now);
		const nowMinutes = parseTimeMinutes(wibTimeStr(now));
		const waSettings = this.openwa?.getSettings();
		const clockOutTime = waSettings?.clockOutReminderTime ?? "16:30";

		const [holiday] = await this.db
			.select({ id: schema.holidays.id })
			.from(schema.holidays)
			.where(eq(schema.holidays.date, dateStr))
			.limit(1);
		if (holiday) return { skipped: "holiday", reminded: 0 };

		const [activeEmployees, allShifts, assignments, todayLogs] =
			await Promise.all([
				this.db
					.select({
						id: schema.employees.id,
						name: schema.employees.name,
						shiftIds: schema.employees.shiftIds,
						whatsappPhone: schema.employees.whatsappPhone,
					})
					.from(schema.employees)
					.where(eq(schema.employees.isActive, true)),
				this.db
					.select()
					.from(schema.shifts)
					.where(eq(schema.shifts.isActive, true)),
				this.db.select().from(schema.employeeShiftAssignments),
				this.db
					.select({
						id: schema.attendanceLogs.id,
						employeeId: schema.attendanceLogs.employeeId,
						timestamp: schema.attendanceLogs.timestamp,
						type: schema.attendanceLogs.type,
						status: schema.attendanceLogs.status,
					})
					.from(schema.attendanceLogs)
					.where(between(schema.attendanceLogs.timestamp, start, end)),
			]);

		const logsByEmployee = new Map<number, AttendanceLogPoint[]>();
		for (const log of todayLogs) {
			const list = logsByEmployee.get(log.employeeId) ?? [];
			list.push(log);
			logsByEmployee.set(log.employeeId, list);
		}

		const missingByShift = new Map<
			number,
			{
				shift: {
					id: number;
					name: string;
					startTime: string;
					endTime: string;
					maxOutTime: string | null;
				};
				employees: Array<{
					name: string;
					whatsappPhone: string | null;
				}>;
			}
		>();

		for (const emp of activeEmployees) {
			const empLogs = logsByEmployee.get(emp.id);
			if (!empLogs?.length) continue;

			const candidateShifts = getCandidateShiftsForDate(
				emp.id,
				emp.shiftIds,
				assignments,
				allShifts,
				dateStr,
			);
			if (!candidateShifts.length) continue;

			const { shift, inLog, outLog } = selectBestShiftForDay(
				empLogs,
				candidateShifts,
			);
			if (!shift || !inLog || outLog) continue;

			const { triggerMinutes, cutoffMinutes } =
				computeShiftClockOutReminderWindow(shift, clockOutTime);
			if (nowMinutes < triggerMinutes || nowMinutes > cutoffMinutes) {
				continue;
			}

			const group = missingByShift.get(shift.id) ?? {
				shift: {
					id: shift.id,
					name: shift.name,
					startTime: shift.startTime,
					endTime: shift.endTime,
					maxOutTime: shift.maxOutTime ?? null,
				},
				employees: [],
			};
			group.employees.push({
				name: emp.name,
				whatsappPhone: emp.whatsappPhone,
			});
			missingByShift.set(shift.id, group);
		}

		if (!missingByShift.size) return { reminded: 0 };

		let totalReminded = 0;

		for (const [shiftId, group] of missingByShift) {
			await this.once(
				"missing-clock-out",
				`${dateStr}:shift:${shiftId}`,
				async () => {
					const tgList = group.employees
						.map((emp) => `• ${escapeTelegramHtml(emp.name)}`)
						.join("\n");
					await this.telegram
						.sendNotification(
							`<b>⚠️ Peringatan: Lupa Absen Pulang (${dateStr})</b>\n📅 Shift: <b>${escapeTelegramHtml(group.shift.name)}</b> (${group.shift.startTime.slice(0, 5)}–${group.shift.endTime.slice(0, 5)} WIB)\n${tgList}`,
						)
						.catch((error) =>
							this.logger.error(
								`Telegram missingClockOut failed: ${(error as Error).message}`,
							),
						);
					if (this.openwa?.getSettings().notifyMissingClockOut) {
						const waList = group.employees
							.map((emp) => `• ${emp.name}`)
							.join("\n");
						await this.openwa
							.sendGroupNotification(
								`⚠️ *Peringatan: Lupa Absen Pulang (${dateStr})*\n📅 Shift: *${group.shift.name}* (${group.shift.startTime.slice(0, 5)}–${group.shift.endTime.slice(0, 5)} WIB)\n${waList}`,
							)
							.catch((error) =>
								this.logger.error(
									`OpenWA missingClockOut group failed: ${(error as Error).message}`,
								),
							);
						for (const [idx, emp] of group.employees.entries()) {
							if (!emp.whatsappPhone) continue;
							await this.openwa
								.sendMissingClockOutReminder(emp, dateStr, idx, group.shift)
								.catch(() => undefined);
						}
					}
					totalReminded += group.employees.length;
				},
			);
		}

		return { reminded: totalReminded };
	}

	private async anomalousCheckin() {
		return this.once("anomalous-checkin", this.periodKey(true), () =>
			this.doAnomalousCheckin(),
		);
	}

	private async doAnomalousCheckin() {
		const end = new Date();
		const start = new Date(end.getTime() - 3_600_000);
		const logs = await this.db
			.select({
				name: schema.employees.name,
				timestamp: schema.attendanceLogs.timestamp,
			})
			.from(schema.attendanceLogs)
			.innerJoin(
				schema.employees,
				eq(schema.attendanceLogs.employeeId, schema.employees.id),
			)
			.where(between(schema.attendanceLogs.timestamp, start, end));
		if (logs.length) {
			const formatWib = (d: Date) =>
				d.toLocaleTimeString("id-ID", { timeZone: "Asia/Jakarta" });
			await this.telegram
				.sendNotification(
					`<b>🚨 PERINGATAN ANOMALI KEAMANAN</b>\n${logs
						.map(
							(log) =>
								`• ${escapeTelegramHtml(log.name)} (${formatWib(log.timestamp)})`,
						)
						.join("\n")}`,
				)
				.catch((error) =>
					this.logger.error(
						`Telegram anomalousCheckin failed: ${(error as Error).message}`,
					),
				);
			if (this.openwa?.getSettings().notifyDailyReport) {
				await this.openwa
					.sendGroupNotification(
						`🚨 *PERINGATAN ANOMALI KEAMANAN*\n${logs
							.map((log) => `• ${log.name} (${formatWib(log.timestamp)} WIB)`)
							.join("\n")}`,
					)
					.catch((error) =>
						this.logger.error(
							`OpenWA anomalousCheckin failed: ${(error as Error).message}`,
						),
					);
			}
		}
	}

	private async deviceDowntime() {
		const now = Date.now();
		const devices = await this.db.select().from(schema.devices);
		const stale = devices.filter(
			(device) => !device.lastSeen || now - device.lastSeen.getTime() > 600_000,
		);
		const newlyOffline = stale.filter((device) => device.isOnline);
		if (stale.length)
			await this.db
				.update(schema.devices)
				.set({ isOnline: false, updatedAt: new Date() })
				.where(
					inArray(
						schema.devices.id,
						stale.map((device) => device.id),
					),
				);
		if (newlyOffline.length) {
			if (this.telegram.isDeviceOfflineNotificationEnabled()) {
				const tgOffline = newlyOffline
					.map((device) => `• ${escapeTelegramHtml(device.name)}`)
					.join("\n");
				await this.telegram
					.sendNotification(`<b>🔴 PERINGATAN KONEKSI MESIN</b>\n${tgOffline}`)
					.catch((error) =>
						this.logger.error(
							`Telegram deviceDowntime failed: ${(error as Error).message}`,
						),
					);
			}
			if (this.openwa?.getSettings().notifyDeviceOffline) {
				const waOffline = newlyOffline
					.map((device) => `• ${device.name}`)
					.join("\n");
				await this.openwa
					.sendGroupNotification(`🔴 *PERINGATAN KONEKSI MESIN*\n${waOffline}`)
					.catch((error) =>
						this.logger.error(
							`OpenWA deviceDowntime failed: ${(error as Error).message}`,
						),
					);
			}
		}
	}

	private async deviceCapacity() {
		return this.once("device-capacity", this.periodKey(), () =>
			this.doDeviceCapacity(),
		);
	}

	private async doDeviceCapacity() {
		const [total] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.attendanceLogs);
		const count = Number(total?.count ?? 0);
		if (count > 45_000) {
			await this.telegram
				.sendNotification(
					`<b>⚠️ PERINGATAN MEMORI MESIN</b>\nLog telah mencapai ${count}/50.000.`,
				)
				.catch((error) =>
					this.logger.error(
						`Telegram deviceCapacity failed: ${(error as Error).message}`,
					),
				);
			if (this.openwa?.getSettings().notifyDailyReport) {
				await this.openwa
					.sendGroupNotification(
						`⚠️ *PERINGATAN MEMORI MESIN*\nLog telah mencapai ${count}/50.000.`,
					)
					.catch((error) =>
						this.logger.error(
							`OpenWA deviceCapacity failed: ${(error as Error).message}`,
						),
					);
			}
		}
	}
}
