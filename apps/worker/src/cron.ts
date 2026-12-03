import type { db as database } from "@adms/database";
import * as schema from "@adms/database";
import { CronJob } from "cron";
import { and, between, eq, gte, inArray, lt, lte, sql } from "drizzle-orm";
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

function wibParts(now = new Date()) {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Jakarta",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).formatToParts(now);
	const get = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((p) => p.type === type)?.value ?? "";
	const dateStr = `${get("year")}-${get("month")}-${get("day")}`;
	const hhmm = `${get("hour")}:${get("minute")}`;
	const [y = 2026, m = 1, d = 1] = dateStr.split("-").map(Number);
	const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
	return { dateStr, hhmm, weekday };
}

function todayRange(now = new Date()) {
	const { dateStr } = wibParts(now);
	const start = new Date(`${dateStr}T00:00:00+07:00`);
	return { dateStr, start, end: new Date(start.getTime() + 86_400_000 - 1) };
}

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
		const waSettings = this.openwa?.getSettings();
		const reminderTime = waSettings?.reminderTime ?? "08:00";
		const { hhmm } = wibParts();
		if (hhmm < reminderTime) return;
		return this.once("missing-clock-in", this.periodKey(), async () => {
			await this.doMissingClockInReminder();
		});
	}

	async doMissingClockInReminder() {
		const { dateStr, start, end } = todayRange();
		const { weekday } = wibParts();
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
					.select({ employeeId: schema.attendanceLogs.employeeId })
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

		const clockedInIds = new Set(todayLogs.map((l) => l.employeeId));
		const leaveIds = new Set(approvedLeaves.map((l) => l.employeeId));

		const missing: Array<{
			name: string;
			whatsappPhone: string | null;
			shift: { name: string; startTime: string; endTime: string };
		}> = [];

		for (const emp of activeEmployees) {
			if (clockedInIds.has(emp.id) || leaveIds.has(emp.id)) continue;
			const datedShiftIds = assignments
				.filter(
					(a) =>
						a.employeeId === emp.id &&
						a.startDate <= dateStr &&
						(!a.endDate || a.endDate >= dateStr),
				)
				.map((a) => a.shiftId);
			const applicableShiftIds = datedShiftIds.length
				? datedShiftIds
				: emp.shiftIds;
			const todayShift = allShifts.find(
				(s) =>
					applicableShiftIds.includes(s.id) &&
					s.workDays.includes(weekday) &&
					(!s.effectiveFrom || dateStr >= s.effectiveFrom) &&
					(!s.effectiveTo || dateStr <= s.effectiveTo),
			);
			if (!todayShift) continue;
			missing.push({
				name: emp.name,
				whatsappPhone: emp.whatsappPhone,
				shift: {
					name: todayShift.name,
					startTime: todayShift.startTime,
					endTime: todayShift.endTime,
				},
			});
		}

		if (!missing.length) return { reminded: 0 };

		const waCfg = this.openwa?.getSettings();
		let personalSent = 0;
		if (this.openwa && waCfg?.enabled && waCfg.notifyMissingClockIn) {
			for (const [idx, item] of missing.entries()) {
				if (!item.whatsappPhone) continue;
				try {
					const sent = await this.openwa.sendMissingClockInReminder(
						item,
						item.shift,
						dateStr,
						idx,
					);
					if (sent) personalSent++;
				} catch (error) {
					this.logger.error(
						`OpenWA missing clock-in reminder failed for ${item.name}: ${(error as Error).message}`,
					);
				}
			}
			const listLines = missing
				.slice(0, 30)
				.map((item) => `• ${item.name} (${item.shift.name})`)
				.join("\n");
			const extra =
				missing.length > 30 ? `\n...dan ${missing.length - 30} lainnya` : "";
			await this.openwa
				.sendGroupNotification(
					`⏰ *Pengingat Pegawai Belum Absen (${dateStr})*\n━━━━━━━━━━━━━━━━━━━━\nTotal belum absen: *${missing.length}* pegawai\n${listLines}${extra}`,
				)
				.catch((error) =>
					this.logger.error(
						`OpenWA missing clock-in group summary failed: ${(error as Error).message}`,
					),
				);
		}

		const tgLines = missing
			.slice(0, 30)
			.map(
				(item) =>
					`• ${escapeTelegramHtml(item.name)} (${escapeTelegramHtml(item.shift.name)})`,
			)
			.join("\n");
		await this.telegram
			.sendNotification(
				`<b>⏰ Pengingat Pegawai Belum Absen (${dateStr})</b>\nTotal belum absen: <b>${missing.length}</b> pegawai\n${tgLines}`,
			)
			.catch(() => undefined);

		return { reminded: missing.length, personalSent };
	}

	private async dailyReport() {
		return this.once("daily-report", this.periodKey(), () =>
			this.doDailyReport(),
		);
	}

	private async doDailyReport() {
		const { dateStr, start, end } = todayRange();
		const [employees] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.employees)
			.where(eq(schema.employees.isActive, true));
		const logs = await this.db
			.select({
				employeeId: schema.attendanceLogs.employeeId,
				status: schema.attendanceLogs.status,
				type: schema.attendanceLogs.type,
			})
			.from(schema.attendanceLogs)
			.where(between(schema.attendanceLogs.timestamp, start, end));
		const total = Number(employees?.count ?? 0);
		const present = new Set(logs.map((log) => log.employeeId)).size;
		const late = logs.filter(
			(log) => log.type === "IN" && log.status === "LATE",
		).length;
		const absent = Math.max(0, total - present);

		await this.telegram
			.sendNotification(
				`<b>📋 [AUTO-REPORT] Rekapitulasi Akhir Hari</b>\n━━━━━━━━━━━━━━━━━━━━━\n👥 Total Pegawai Aktif: <b>${total}</b>\n✅ Hadir: <b>${present}</b>\n⚠️ Terlambat: <b>${late}</b>\n❌ Tidak Hadir: <b>${absent}</b>`,
			)
			.catch((error) =>
				this.logger.error(
					`Telegram dailyReport failed: ${(error as Error).message}`,
				),
			);

		if (this.openwa?.getSettings().notifyDailyReport) {
			await this.openwa
				.sendGroupNotification(
					`📋 *[AUTO-REPORT] Rekapitulasi Akhir Hari (${dateStr})*\n━━━━━━━━━━━━━━━━━━━━\n👥 Total Pegawai Aktif: *${total}*\n✅ Hadir: *${present}*\n⚠️ Terlambat: *${late}*\n❌ Tidak Hadir: *${absent}*`,
				)
				.catch((error) =>
					this.logger.error(
						`OpenWA dailyReport failed: ${(error as Error).message}`,
					),
				);
		}
	}

	private async missingClockOut() {
		const waSettings = this.openwa?.getSettings();
		const clockOutTime = waSettings?.clockOutReminderTime ?? "16:30";
		const { hhmm } = wibParts();
		if (hhmm < clockOutTime) return;
		return this.once("missing-clock-out", this.periodKey(), () =>
			this.doMissingClockOut(),
		);
	}

	private async doMissingClockOut() {
		const { dateStr, start, end } = todayRange();
		const logs = await this.db
			.select({
				employeeId: schema.attendanceLogs.employeeId,
				type: schema.attendanceLogs.type,
				name: schema.employees.name,
				whatsappPhone: schema.employees.whatsappPhone,
			})
			.from(schema.attendanceLogs)
			.innerJoin(
				schema.employees,
				eq(schema.attendanceLogs.employeeId, schema.employees.id),
			)
			.where(between(schema.attendanceLogs.timestamp, start, end));
		const checkedIn = new Map<
			number,
			{ name: string; whatsappPhone: string | null }
		>();
		const checkedOut = new Set<number>();
		for (const log of logs) {
			if (log.type === "IN")
				checkedIn.set(log.employeeId, {
					name: log.name,
					whatsappPhone: log.whatsappPhone,
				});
			if (log.type === "OUT") checkedOut.add(log.employeeId);
		}
		const missingEntries = [...checkedIn]
			.filter(([id]) => !checkedOut.has(id))
			.map(([, emp]) => emp);
		if (missingEntries.length) {
			const tgList = missingEntries
				.map((emp) => `• ${escapeTelegramHtml(emp.name)}`)
				.join("\n");
			await this.telegram
				.sendNotification(`<b>⚠️ Peringatan: Lupa Absen Keluar</b>\n${tgList}`)
				.catch((error) =>
					this.logger.error(
						`Telegram missingClockOut failed: ${(error as Error).message}`,
					),
				);
			if (this.openwa?.getSettings().notifyMissingClockOut) {
				const waList = missingEntries.map((emp) => `• ${emp.name}`).join("\n");
				await this.openwa
					.sendGroupNotification(
						`⚠️ *Peringatan: Lupa Absen Pulang (${dateStr})*\n${waList}`,
					)
					.catch((error) =>
						this.logger.error(
							`OpenWA missingClockOut group failed: ${(error as Error).message}`,
						),
					);
				for (const [idx, emp] of missingEntries.entries()) {
					if (!emp.whatsappPhone) continue;
					await this.openwa
						.sendMissingClockOutReminder(emp, dateStr, idx)
						.catch(() => undefined);
				}
			}
		}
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
