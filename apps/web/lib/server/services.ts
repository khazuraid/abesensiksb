import { randomUUID, timingSafeEqual } from "node:crypto";
import * as schema from "@adms/database";
import type {
	CreateDevice,
	CreateEmployee,
	CreateHoliday,
	CreateShift,
	SendCommand,
	UpdateDevice,
	UpdateEmployee,
	UpdateHoliday,
	UpdateShift,
} from "@adms/shared-types";
import * as bcrypt from "bcrypt";
import type { Queue } from "bullmq";
import {
	and,
	asc,
	between,
	count,
	desc,
	eq,
	gte,
	ilike,
	inArray,
	isNull,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import ExcelJS from "exceljs";

const { Workbook } = ExcelJS;

import { computePenalty } from "../pdf-design";
import { ApiError, parseDeviceTimestamp, type SessionUser } from "./api";
import { createToken } from "./auth";
import {
	createPageMeta,
	normalizePageParams,
	type PageParams,
} from "./pagination";
import { assertValidShiftAssignmentRange } from "./shift-assignment";

type Db = typeof schema.db;
type DbExecutor = Pick<Db, "execute" | "select">;
type Logger = Pick<Console, "debug" | "error" | "info" | "log" | "warn">;

type ListFilter = PageParams & { search?: string };

function jaspelPeriod(date: Date | string) {
	const value = date instanceof Date ? date : new Date(`${date}T00:00:00`);
	return { month: value.getMonth() + 1, year: value.getFullYear() };
}

async function lockJaspelPeriod(db: DbExecutor, date: Date | string) {
	const { month, year } = jaspelPeriod(date);
	await db.execute(sql`SELECT pg_advisory_xact_lock(${year}, ${month})`);
}

async function assertJaspelPeriodMutable(db: DbExecutor, date: Date | string) {
	const { month, year } = jaspelPeriod(date);
	await lockJaspelPeriod(db, date);
	const [fund] = await db
		.select({ status: schema.jaspelFunds.status })
		.from(schema.jaspelFunds)
		.where(
			and(
				eq(schema.jaspelFunds.month, month),
				eq(schema.jaspelFunds.year, year),
			),
		)
		.limit(1);
	if (fund && fund.status !== "DRAFT")
		throw new ApiError(409, "Jaspel source period is locked");
}

export class UsersService {
	constructor(private db: Db) {}

	async findAll(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? or(
					ilike(schema.users.name, `%${filter.search}%`),
					ilike(schema.users.email, `%${filter.search}%`),
				)
			: undefined;
		const data = await this.db
			.select({
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
				createdAt: schema.users.createdAt,
			})
			.from(schema.users)
			.where(where)
			.orderBy(asc(schema.users.name))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.users)
			.where(where);
		return { data, meta: createPageMeta(total, pagination) };
	}

	async findOne(id: number) {
		const [user] = await this.db
			.select()
			.from(schema.users)
			.where(eq(schema.users.id, id));
		return user ?? null;
	}

	async findPublicOne(id: number) {
		const [user] = await this.db
			.select({
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
				createdAt: schema.users.createdAt,
				updatedAt: schema.users.updatedAt,
			})
			.from(schema.users)
			.where(eq(schema.users.id, id));
		if (!user) throw new ApiError(404, "User tidak ditemukan");
		return user;
	}

	async findByEmail(email: string) {
		const [user] = await this.db
			.select()
			.from(schema.users)
			.where(eq(schema.users.email, email));
		return user ?? null;
	}

	async create(data: {
		email: string;
		name: string;
		role: "ADMIN" | "HRD" | "USER";
		password: string;
	}) {
		const [user] = await this.db
			.insert(schema.users)
			.values({ ...data, password: await bcrypt.hash(data.password, 12) })
			.returning({
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
			});
		return user;
	}

	async adminUpdate(
		id: number,
		data: { email?: string; name?: string; role?: "ADMIN" | "HRD" | "USER" },
	) {
		const [user] = await this.db
			.update(schema.users)
			.set({
				...data,
				sessionVersion: sql`${schema.users.sessionVersion} + 1`,
				updatedAt: new Date(),
			})
			.where(eq(schema.users.id, id))
			.returning({
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
			});
		if (!user) throw new ApiError(404, "User tidak ditemukan");
		return user;
	}

	async resetPassword(id: number, password: string) {
		await this.updatePassword(id, await bcrypt.hash(password, 12));
		return { message: "Password berhasil direset" };
	}

	async update(id: number, data: { name?: string; email?: string }) {
		const [user] = await this.db
			.update(schema.users)
			.set({ ...data, updatedAt: new Date() })
			.where(eq(schema.users.id, id))
			.returning({
				id: schema.users.id,
				email: schema.users.email,
				name: schema.users.name,
				role: schema.users.role,
			});
		if (!user) throw new ApiError(404, "User tidak ditemukan");
		return user;
	}

	updatePassword(id: number, password: string) {
		return this.db
			.update(schema.users)
			.set({
				password,
				sessionVersion: sql`${schema.users.sessionVersion} + 1`,
				updatedAt: new Date(),
			})
			.where(eq(schema.users.id, id));
	}
}

export class AuthService {
	constructor(private users: UsersService) {}

	async login(data: { email: string; password: string }) {
		const user = await this.users.findByEmail(data.email);
		if (!user || !(await bcrypt.compare(data.password, user.password))) {
			throw new ApiError(401, "Kredensial tidak valid");
		}
		const session: SessionUser = {
			userId: user.id,
			email: user.email,
			role: user.role,
			sessionVersion: user.sessionVersion,
		};
		return {
			access_token: createToken(session),
			user: {
				id: user.id,
				name: user.name,
				email: user.email,
				role: user.role,
			},
		};
	}

	async changePassword(
		userId: number,
		currentPassword: string,
		newPassword: string,
	) {
		const user = await this.users.findOne(userId);
		if (!user || !(await bcrypt.compare(currentPassword, user.password))) {
			throw new ApiError(
				401,
				user ? "Password lama salah" : "User tidak ditemukan",
			);
		}
		await this.users.updatePassword(userId, await bcrypt.hash(newPassword, 12));
		return { message: "Password berhasil diubah" };
	}
}

export class AuditService {
	constructor(private db: Db) {}

	async record(data: {
		userId?: number;
		action: string;
		target: string;
		details?: Record<string, unknown>;
	}) {
		await this.db.insert(schema.auditLogs).values(data);
	}

	async findAll(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? or(
					ilike(schema.auditLogs.action, `%${filter.search}%`),
					ilike(schema.auditLogs.target, `%${filter.search}%`),
				)
			: undefined;
		const data = await this.db
			.select({
				id: schema.auditLogs.id,
				action: schema.auditLogs.action,
				target: schema.auditLogs.target,
				details: schema.auditLogs.details,
				createdAt: schema.auditLogs.createdAt,
				user: {
					id: schema.users.id,
					name: schema.users.name,
					email: schema.users.email,
				},
			})
			.from(schema.auditLogs)
			.leftJoin(schema.users, eq(schema.users.id, schema.auditLogs.userId))
			.where(where)
			.orderBy(desc(schema.auditLogs.createdAt))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.auditLogs)
			.where(where);
		return { data, meta: createPageMeta(total, pagination) };
	}
}

function normalizeWhatsappPhone(raw?: string | null): string | null {
	if (!raw) return null;
	const digits = raw.replace(/\D+/g, "");
	if (!digits) return null;
	if (digits.startsWith("0")) return `62${digits.slice(1)}`;
	if (digits.startsWith("8")) return `62${digits}`;
	return digits;
}

export class EmployeesService {
	constructor(private db: Db) {}
	async findAll(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? or(
					ilike(schema.employees.name, `%${filter.search}%`),
					ilike(schema.employees.employeeCode, `%${filter.search}%`),
					ilike(schema.employees.department, `%${filter.search}%`),
				)
			: undefined;
		const rows = await this.db
			.select()
			.from(schema.employees)
			.where(where)
			.orderBy(asc(schema.employees.name))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.employees)
			.where(where);
		return {
			data: await this.withShiftAssignments(rows),
			meta: createPageMeta(total, pagination),
		};
	}
	async findOne(id: number) {
		const [result] = await this.db
			.select()
			.from(schema.employees)
			.where(eq(schema.employees.id, id));
		if (!result) throw new ApiError(404, `Employee with ID ${id} not found`);
		return (await this.withShiftAssignments([result]))[0];
	}
	private async replaceShiftAssignments(
		tx: Pick<Db, "delete" | "insert" | "select">,
		employeeIds: number[],
		shiftIds: number[],
	) {
		if (!employeeIds.length) return;
		await tx
			.delete(schema.employeeShiftAssignments)
			.where(inArray(schema.employeeShiftAssignments.employeeId, employeeIds));
		if (!shiftIds.length) return;
		const shiftsData = await tx
			.select()
			.from(schema.shifts)
			.where(inArray(schema.shifts.id, shiftIds));
		const assignmentGroupId = randomUUID();
		await tx.insert(schema.employeeShiftAssignments).values(
			employeeIds.flatMap((employeeId) =>
				shiftIds.map((shiftId) => {
					const shift = shiftsData.find((s) => s.id === shiftId);
					return {
						employeeId,
						shiftId,
						assignmentGroupId,
						startDate: shift?.effectiveFrom ?? "1970-01-01",
						endDate: shift?.effectiveTo ?? null,
					};
				}),
			),
		);
	}
	async create(data: CreateEmployee) {
		await this.validateShiftIds(data.shiftIds);
		const payload = {
			...data,
			whatsappPhone: normalizeWhatsappPhone(data.whatsappPhone),
		};
		return this.db.transaction(async (tx) => {
			const [result] = await tx
				.insert(schema.employees)
				.values(payload)
				.returning();
			if (result && data.shiftIds?.length) {
				await this.replaceShiftAssignments(tx, [result.id], data.shiftIds);
			}
			return result;
		});
	}
	async bulkCreate(data: CreateEmployee[]) {
		if (!data.length) return [];
		await this.validateShiftIds(data.flatMap((employee) => employee.shiftIds));
		const payload = data.map((item) => ({
			...item,
			whatsappPhone: normalizeWhatsappPhone(item.whatsappPhone),
		}));
		return this.db.transaction(async (tx) => {
			const inserted = await tx
				.insert(schema.employees)
				.values(payload)
				.returning();
			for (const emp of inserted) {
				if (emp.shiftIds?.length) {
					await this.replaceShiftAssignments(tx, [emp.id], emp.shiftIds);
				}
			}
			return inserted;
		});
	}
	async update(id: number, data: UpdateEmployee) {
		if (data.shiftIds) await this.validateShiftIds(data.shiftIds);
		const payload = {
			...data,
			...(data.whatsappPhone !== undefined
				? { whatsappPhone: normalizeWhatsappPhone(data.whatsappPhone) }
				: {}),
		};
		return this.db.transaction(async (tx) => {
			const [result] = await tx
				.update(schema.employees)
				.set({ ...payload, updatedAt: new Date() })
				.where(eq(schema.employees.id, id))
				.returning();
			if (!result) throw new ApiError(404, `Employee with ID ${id} not found`);
			if (data.shiftIds !== undefined) {
				await this.replaceShiftAssignments(tx, [id], data.shiftIds);
			}
			return result;
		});
	}
	async remove(id: number) {
		const [result] = await this.db
			.delete(schema.employees)
			.where(eq(schema.employees.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Employee with ID ${id} not found`);
		return { message: "Employee deleted successfully" };
	}
	async bulkAssignShift(employeeIds: number[] | null, shiftIds: number[]) {
		await this.validateShiftIds(shiftIds);
		let resolvedIds: number[] = employeeIds ?? [];
		if (employeeIds === null) {
			const allEmployees = await this.db
				.select({ id: schema.employees.id })
				.from(schema.employees);
			resolvedIds = allEmployees.map((e) => e.id);
			if (resolvedIds.length === 0)
				throw new ApiError(404, "Tidak ada pegawai untuk diberi shift");
		}
		const employees = await this.db
			.select({ id: schema.employees.id })
			.from(schema.employees)
			.where(inArray(schema.employees.id, resolvedIds));
		if (employees.length !== new Set(resolvedIds).size)
			throw new ApiError(404, "Pegawai tidak ditemukan");
		await this.db.transaction(async (tx) => {
			await this.replaceShiftAssignments(tx, resolvedIds, shiftIds);
			await tx
				.update(schema.employees)
				.set({ shiftIds, updatedAt: new Date() })
				.where(inArray(schema.employees.id, resolvedIds));
		});
		return { message: `Shift diterapkan ke ${resolvedIds.length} pegawai` };
	}
	async resolveEmployeeId(userId: number) {
		const [employee] = await this.db
			.select({ id: schema.employees.id })
			.from(schema.employees)
			.where(eq(schema.employees.userId, userId));
		if (!employee)
			throw new ApiError(403, "Akun belum terhubung ke data pegawai");
		return employee.id;
	}
	async resolveEmployeeIdentity(userId: number) {
		const [employee] = await this.db
			.select({
				id: schema.employees.id,
				biometricId: schema.employees.biometricId,
				employeeCode: schema.employees.employeeCode,
			})
			.from(schema.employees)
			.where(eq(schema.employees.userId, userId));
		if (!employee)
			throw new ApiError(403, "Akun belum terhubung ke data pegawai");
		return employee;
	}
	async validateShiftIds(shiftIds: number[]) {
		if (!shiftIds.length) return;
		const rows = await this.db
			.select({ id: schema.shifts.id })
			.from(schema.shifts)
			.where(
				and(
					inArray(schema.shifts.id, shiftIds),
					eq(schema.shifts.isActive, true),
				),
			);
		if (rows.length !== new Set(shiftIds).size)
			throw new ApiError(400, "Shift tidak valid atau tidak aktif");
	}
	private async withShiftAssignments<T extends { id: number }>(rows: T[]) {
		if (!rows.length) return [];
		const assignments = await this.db
			.select({
				id: schema.employeeShiftAssignments.id,
				employeeId: schema.employeeShiftAssignments.employeeId,
				shiftId: schema.employeeShiftAssignments.shiftId,
				startDate: schema.employeeShiftAssignments.startDate,
				endDate: schema.employeeShiftAssignments.endDate,
				shiftName: schema.shifts.name,
				startTime: schema.shifts.startTime,
				endTime: schema.shifts.endTime,
			})
			.from(schema.employeeShiftAssignments)
			.innerJoin(
				schema.shifts,
				eq(schema.shifts.id, schema.employeeShiftAssignments.shiftId),
			)
			.where(
				inArray(
					schema.employeeShiftAssignments.employeeId,
					rows.map((row) => row.id),
				),
			)
			.orderBy(desc(schema.employeeShiftAssignments.startDate));
		return rows.map((row) => ({
			...row,
			shiftAssignments: assignments.filter(
				(assignment) => assignment.employeeId === row.id,
			),
		}));
	}
}

export class ShiftsService {
	constructor(private db: Db) {}
	async findAll(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? ilike(schema.shifts.name, `%${filter.search}%`)
			: undefined;
		const data = await this.db
			.select()
			.from(schema.shifts)
			.where(where)
			.orderBy(asc(schema.shifts.name))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.shifts)
			.where(where);
		return { data, meta: createPageMeta(total, pagination) };
	}
	async findOne(id: number) {
		const [result] = await this.db
			.select()
			.from(schema.shifts)
			.where(eq(schema.shifts.id, id));
		if (!result) throw new ApiError(404, `Shift with ID ${id} not found`);
		return result;
	}
	private sanitizeShiftData<T extends Partial<CreateShift>>(data: T): T {
		return {
			...data,
			minInTime: data.minInTime || null,
			maxLateTime: data.maxLateTime || null,
			minOutTime: data.minOutTime || null,
			maxOutTime: data.maxOutTime || null,
			effectiveFrom: data.effectiveFrom || null,
			effectiveTo: data.effectiveTo || null,
		};
	}
	private assertValidEffectiveRange(
		effectiveFrom?: string | null,
		effectiveTo?: string | null,
	) {
		if (!effectiveFrom || !effectiveTo) return;
		try {
			assertValidShiftAssignmentRange(effectiveFrom, effectiveTo);
		} catch (error) {
			throw new ApiError(
				400,
				error instanceof Error
					? error.message
					: "Rentang tanggal shift tidak valid",
			);
		}
	}
	async create(data: CreateShift) {
		const sanitized = this.sanitizeShiftData(data);
		this.assertValidEffectiveRange(
			sanitized.effectiveFrom,
			sanitized.effectiveTo,
		);
		const [result] = await this.db
			.insert(schema.shifts)
			.values(sanitized)
			.returning();
		return result;
	}
	async update(id: number, data: UpdateShift) {
		const sanitized = this.sanitizeShiftData(data);
		this.assertValidEffectiveRange(
			sanitized.effectiveFrom,
			sanitized.effectiveTo,
		);
		return this.db.transaction(async (tx) => {
			const [result] = await tx
				.update(schema.shifts)
				.set({ ...sanitized, updatedAt: new Date() })
				.where(eq(schema.shifts.id, id))
				.returning();
			if (!result) throw new ApiError(404, `Shift with ID ${id} not found`);
			await tx
				.update(schema.employeeShiftAssignments)
				.set({
					startDate: result.effectiveFrom ?? "1970-01-01",
					endDate: result.effectiveTo ?? null,
				})
				.where(eq(schema.employeeShiftAssignments.shiftId, id));
			return result;
		});
	}
	async remove(id: number) {
		return this.db.transaction(async (tx) => {
			await tx
				.delete(schema.employeeShiftAssignments)
				.where(eq(schema.employeeShiftAssignments.shiftId, id));
			const affectedEmployees = await tx
				.select({
					id: schema.employees.id,
					shiftIds: schema.employees.shiftIds,
				})
				.from(schema.employees);
			for (const emp of affectedEmployees) {
				if (emp.shiftIds.includes(id)) {
					await tx
						.update(schema.employees)
						.set({
							shiftIds: emp.shiftIds.filter((shiftId) => shiftId !== id),
							updatedAt: new Date(),
						})
						.where(eq(schema.employees.id, emp.id));
				}
			}
			const [result] = await tx
				.delete(schema.shifts)
				.where(eq(schema.shifts.id, id))
				.returning();
			if (!result) throw new ApiError(404, `Shift with ID ${id} not found`);
			return { message: "Shift deleted successfully" };
		});
	}
}

export class DevicesService {
	constructor(private db: Db) {}
	private maskDevice<T extends { webhookSecret?: string | null }>(
		device: T,
	): T {
		return {
			...device,
			webhookSecret: device.webhookSecret ? "********" : device.webhookSecret,
		};
	}
	async findAll(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? or(
					ilike(schema.devices.name, `%${filter.search}%`),
					ilike(schema.devices.serialNumber, `%${filter.search}%`),
				)
			: undefined;
		const data = await this.db
			.select()
			.from(schema.devices)
			.where(where)
			.orderBy(asc(schema.devices.name))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.devices)
			.where(where);
		return {
			data: data.map((item) => this.maskDevice(item)),
			meta: createPageMeta(total, pagination),
		};
	}
	async findOne(id: number) {
		const [result] = await this.db
			.select()
			.from(schema.devices)
			.where(eq(schema.devices.id, id));
		if (!result) throw new ApiError(404, `Device with ID ${id} not found`);
		return this.maskDevice(result);
	}
	async create(data: CreateDevice) {
		const [result] = await this.db
			.insert(schema.devices)
			.values(data)
			.returning();
		return result ? this.maskDevice(result) : result;
	}
	async update(id: number, data: UpdateDevice) {
		const sanitized = { ...data };
		if (sanitized.webhookSecret === "********") {
			delete sanitized.webhookSecret;
		}
		const [result] = await this.db
			.update(schema.devices)
			.set({ ...sanitized, updatedAt: new Date() })
			.where(eq(schema.devices.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Device with ID ${id} not found`);
		return this.maskDevice(result);
	}
	async remove(id: number) {
		const [result] = await this.db
			.delete(schema.devices)
			.where(eq(schema.devices.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Device with ID ${id} not found`);
		return { message: "Device deleted successfully" };
	}
	async setBlocked(id: number, blocked: boolean) {
		const [result] = await this.db
			.update(schema.devices)
			.set({ isBlocked: blocked, updatedAt: new Date() })
			.where(eq(schema.devices.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Device with ID ${id} not found`);
		return result;
	}
	async getCommands(deviceId: number, filter: PageParams = {}) {
		const pagination = normalizePageParams(filter);
		const where = eq(schema.deviceCommands.deviceId, deviceId);
		const data = await this.db
			.select()
			.from(schema.deviceCommands)
			.where(where)
			.orderBy(desc(schema.deviceCommands.createdAt))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.deviceCommands)
			.where(where);
		return { data, meta: createPageMeta(total, pagination) };
	}
	async sendCommand(dto: SendCommand) {
		await this.findOne(dto.deviceId);
		if (dto.type === "command.system")
			throw new ApiError(400, "System commands are disabled");
		const commands: string[] = [];
		switch (dto.type) {
			case "check":
				commands.push("CHECK");
				break;
			case "reset":
				await this.db
					.update(schema.devices)
					.set({ stamp: "0", opStamp: "0", updatedAt: new Date() })
					.where(eq(schema.devices.id, dto.deviceId));
				commands.push("CHECK");
				break;
			case "info":
				commands.push("INFO");
				break;
			case "log":
				commands.push("LOG");
				break;
			case "reboot":
				commands.push("REBOOT");
				break;
			case "reload":
				commands.push("RELOAD OPTIONS");
				break;
			case "set.timezone":
				commands.push(`SET OPTION DtFmt=${dto.timezone ?? 7}`, "REBOOT");
				break;
			case "set.time": {
				const now = new Date();
				const p = (n: number) => String(n).padStart(2, "0");
				commands.push(
					`SET OPTION DateTime=${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`,
				);
				break;
			}
			case "camera.enable":
				commands.push("SET OPTION CapturePhoto=1", "SET OPTION PhotoStamp=1");
				break;
			case "camera.disable":
				commands.push("SET OPTION CapturePhoto=0");
				break;
			case "set.volume":
				commands.push(`SET OPTION VOLUME=${dto.volume ?? 50}`);
				break;
			case "set.language":
				commands.push(`SET OPTION Language=${dto.language ?? "83"}`);
				break;
			case "user.info":
				if (!dto.user_id) throw new ApiError(400, "user_id is required");
				commands.push(
					`DATA QUERY USERINFO PIN=${dto.user_id}`,
					`DATA QUERY FINGERTMP PIN=${dto.user_id}`,
				);
				break;
			case "user.sync":
				commands.push("DATA QUERY USERINFO");
				break;
			case "user.edit": {
				if (!dto.user_id) throw new ApiError(400, "user_id is required");
				const parts = [`PIN=${dto.user_id}`];
				if (dto.name) parts.push(`Name=${dto.name}`);
				if (dto.privilege !== undefined) parts.push(`Pri=${dto.privilege}`);
				if (dto.password !== undefined) parts.push(`Passwd=${dto.password}`);
				commands.push(`DATA UPDATE USERINFO ${parts.join("\t")}`);
				break;
			}
			case "user.delete":
				if (!dto.user_id) throw new ApiError(400, "user_id is required");
				commands.push(
					`DATA DELETE USERINFO PIN=${dto.user_id}`,
					`DATA DELETE FINGERTMP PIN=${dto.user_id}`,
				);
				break;
			case "user.clone":
				return this.cloneUser(dto);
			case "user.move":
				return this.moveUser(dto);
			case "attendance.download":
			case "attendance.verify":
				if (!dto.start_date || !dto.end_date)
					throw new ApiError(400, "start_date and end_date required");
				commands.push(
					`${dto.type === "attendance.download" ? "DATA QUERY" : "VERIFY SUM"} ATTLOG StartTime=${dto.start_date} 00:00:00	EndTime=${dto.end_date} 23:59:59`,
				);
				break;
			case "attendance.clear":
				commands.push("CLEAR LOG");
				break;
			default:
				throw new ApiError(
					400,
					`Unsupported command type: ${(dto as { type: string }).type}`,
				);
		}
		const results = [];
		for (const command of commands) {
			const [result] = await this.db
				.insert(schema.deviceCommands)
				.values({ deviceId: dto.deviceId, command })
				.returning();
			results.push(result);
		}
		return results;
	}
	private async cloneUser(dto: SendCommand) {
		if (!dto.user_id || !dto.device_target?.length)
			throw new ApiError(400, "user_id and device_target are required");
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(
				or(
					eq(schema.employees.biometricId, dto.user_id),
					eq(schema.employees.employeeCode, dto.user_id),
				),
			);
		const templates = await this.db
			.select()
			.from(schema.fingerprintTemplates)
			.where(
				and(
					eq(schema.fingerprintTemplates.deviceId, dto.deviceId),
					eq(schema.fingerprintTemplates.userId, dto.user_id),
				),
			);
		const results = [];
		for (const deviceId of dto.device_target) {
			if (deviceId === dto.deviceId) continue;
			const [user] = await this.db
				.insert(schema.deviceCommands)
				.values({
					deviceId,
					command: `DATA UPDATE USERINFO PIN=${dto.user_id}\tName=${employee?.name ?? dto.user_id}\tPri=0\tPasswd=\tCard=\tGrp=`,
				})
				.returning();
			results.push(user);
			for (const template of templates) {
				if (!template.template) continue;
				const [fp] = await this.db
					.insert(schema.deviceCommands)
					.values({
						deviceId,
						command: `DATA UPDATE FINGERTMP PIN=${template.userId}\tFID=${template.fid}\tSize=${template.size ?? 0}\tValid=${template.valid ? 1 : 0}\tTMP=${template.template}`,
					})
					.returning();
				results.push(fp);
			}
		}
		return results;
	}

	private async moveUser(dto: SendCommand) {
		const results = await this.cloneUser(dto);
		const [del1] = await this.db
			.insert(schema.deviceCommands)
			.values({
				deviceId: dto.deviceId,
				command: `DATA DELETE USERINFO PIN=${dto.user_id}`,
			})
			.returning();
		results.push(del1);
		const [del2] = await this.db
			.insert(schema.deviceCommands)
			.values({
				deviceId: dto.deviceId,
				command: `DATA DELETE FINGERTMP PIN=${dto.user_id}`,
			})
			.returning();
		results.push(del2);
		return results;
	}
}

export type AttendanceLogFilter = {
	from?: Date;
	to?: Date;
	status?: string;
	deviceId?: number;
	limit?: number;
	page?: number;
	search?: string;
};

export class AttendanceLogsService {
	constructor(
		private db: Db,
		private shiftEngine?: ShiftEngineService,
	) {}
	async findAll(
		filter: AttendanceLogFilter & { employeeId?: number; all?: boolean } = {},
	) {
		const pagination = filter.all ? undefined : normalizePageParams(filter);
		const conditions: SQL[] = [];
		if (filter.employeeId)
			conditions.push(eq(schema.attendanceLogs.employeeId, filter.employeeId));
		if (filter.from)
			conditions.push(gte(schema.attendanceLogs.timestamp, filter.from));
		if (filter.to)
			conditions.push(lte(schema.attendanceLogs.timestamp, filter.to));
		if (
			filter.status &&
			["PRESENT", "LATE", "ABSENT", "EARLY_OUT"].includes(filter.status)
		)
			conditions.push(
				eq(
					schema.attendanceLogs.status,
					filter.status as (typeof schema.attendanceLogs.status.enumValues)[number],
				),
			);
		if (filter.deviceId)
			conditions.push(eq(schema.attendanceLogs.deviceId, filter.deviceId));
		if (filter.search)
			conditions.push(
				or(
					ilike(schema.employees.name, `%${filter.search}%`),
					ilike(schema.employees.employeeCode, `%${filter.search}%`),
				) as SQL,
			);
		const where = conditions.length ? and(...conditions) : undefined;
		const query = this.db
			.select({
				id: schema.attendanceLogs.id,
				employeeId: schema.attendanceLogs.employeeId,
				deviceId: schema.attendanceLogs.deviceId,
				timestamp: schema.attendanceLogs.timestamp,
				type: schema.attendanceLogs.type,
				status: schema.attendanceLogs.status,
				photoUrl: schema.attendanceLogs.photoUrl,
				verified: schema.attendanceLogs.verified,
				employee: {
					name: schema.employees.name,
					employeeCode: schema.employees.employeeCode,
					department: schema.employees.department,
					position: schema.employees.position,
				},
				device: {
					name: schema.devices.name,
					serialNumber: schema.devices.serialNumber,
				},
			})
			.from(schema.attendanceLogs)
			.leftJoin(
				schema.employees,
				eq(schema.attendanceLogs.employeeId, schema.employees.id),
			)
			.leftJoin(
				schema.devices,
				eq(schema.attendanceLogs.deviceId, schema.devices.id),
			)
			.where(where)
			.orderBy(desc(schema.attendanceLogs.timestamp));
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.attendanceLogs)
			.leftJoin(
				schema.employees,
				eq(schema.attendanceLogs.employeeId, schema.employees.id),
			)
			.where(where);
		return {
			data: pagination
				? await query.limit(pagination.limit).offset(pagination.offset)
				: await query,
			meta: createPageMeta(
				total,
				pagination ?? { page: 1, limit: Math.max(total, 1), offset: 0 },
			),
		};
	}
	async createCorrection(
		attendanceLogId: number,
		requestedBy: number,
		newTimestamp: Date,
		reason: string,
		overrideType?: "IN" | "OUT",
	) {
		return this.db.transaction(async (tx) => {
			const [log] = await tx
				.select({
					id: schema.attendanceLogs.id,
					timestamp: schema.attendanceLogs.timestamp,
					type: schema.attendanceLogs.type,
					employeeId: schema.attendanceLogs.employeeId,
					shiftIds: schema.employees.shiftIds,
				})
				.from(schema.attendanceLogs)
				.innerJoin(
					schema.employees,
					eq(schema.employees.id, schema.attendanceLogs.employeeId),
				)
				.where(eq(schema.attendanceLogs.id, attendanceLogId));
			if (!log) throw new ApiError(404, "Attendance log not found");
			await assertJaspelPeriodMutable(tx, log.timestamp);
			await assertJaspelPeriodMutable(tx, newTimestamp);
			const effectiveType = overrideType ?? log.type;
			// Auto-apply: koreksi dari manajer langsung diterapkan, tidak menunggu review
			const evaluation = this.shiftEngine
				? await this.shiftEngine.evaluateAttendance({
						employeeId: log.employeeId,
						shiftIds: log.shiftIds,
						timestamp: newTimestamp,
						type: effectiveType,
					})
				: ("PRESENT" as const);
			await tx
				.update(schema.attendanceLogs)
				.set({
					timestamp: newTimestamp,
					type: effectiveType,
					status: evaluation,
					verified: true,
				})
				.where(eq(schema.attendanceLogs.id, attendanceLogId));
			const [result] = await tx
				.insert(schema.attendanceCorrections)
				.values({
					attendanceLogId,
					requestedBy,
					oldTimestamp: log.timestamp,
					newTimestamp,
					reason,
					status: "APPROVED",
					reviewedBy: requestedBy,
					reviewNote: "Auto-applied",
				})
				.returning();
			return result;
		});
	}
	async findCorrections(filter: PageParams = {}) {
		const pagination = normalizePageParams(filter);
		const data = await this.db
			.select()
			.from(schema.attendanceCorrections)
			.orderBy(desc(schema.attendanceCorrections.createdAt))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.attendanceCorrections);
		return { data, meta: createPageMeta(total, pagination) };
	}
	async reviewCorrection(
		id: number,
		reviewedBy: number,
		status: "APPROVED" | "REJECTED",
		reviewNote?: string,
	) {
		return this.db.transaction(async (tx) => {
			const [correction] = await tx
				.update(schema.attendanceCorrections)
				.set({ status: "PROCESSING", reviewedBy, updatedAt: new Date() })
				.where(
					and(
						eq(schema.attendanceCorrections.id, id),
						eq(schema.attendanceCorrections.status, "PENDING"),
					),
				)
				.returning();
			if (!correction)
				throw new ApiError(404, "Correction not found or already processed");
			await assertJaspelPeriodMutable(tx, correction.oldTimestamp);
			await assertJaspelPeriodMutable(tx, correction.newTimestamp);
			if (status === "APPROVED") {
				const [log] = await tx
					.select({
						employeeId: schema.attendanceLogs.employeeId,
						type: schema.attendanceLogs.type,
						shiftIds: schema.employees.shiftIds,
					})
					.from(schema.attendanceLogs)
					.innerJoin(
						schema.employees,
						eq(schema.employees.id, schema.attendanceLogs.employeeId),
					)
					.where(eq(schema.attendanceLogs.id, correction.attendanceLogId));
				if (!log) throw new ApiError(404, "Attendance log not found");
				const evaluation = this.shiftEngine
					? await this.shiftEngine.evaluateAttendance({
							employeeId: log.employeeId,
							shiftIds: log.shiftIds,
							timestamp: correction.newTimestamp,
							type: log.type,
						})
					: ("PRESENT" as const);
				await tx
					.update(schema.attendanceLogs)
					.set({
						timestamp: correction.newTimestamp,
						status: evaluation,
						verified: true,
					})
					.where(eq(schema.attendanceLogs.id, correction.attendanceLogId));
			}
			const [result] = await tx
				.update(schema.attendanceCorrections)
				.set({ status, reviewedBy, reviewNote, updatedAt: new Date() })
				.where(
					and(
						eq(schema.attendanceCorrections.id, id),
						eq(schema.attendanceCorrections.status, "PROCESSING"),
					),
				)
				.returning();
			return result;
		});
	}
	async generateExcel(
		filter: AttendanceLogFilter & { employeeId?: number } = {},
	) {
		const workbook = new Workbook(),
			sheet = workbook.addWorksheet("Log Absensi");
		sheet.columns = [
			{ header: "WAKTU (WIB)", key: "timestamp", width: 22 },
			{ header: "NIP", key: "code", width: 18 },
			{ header: "PEGAWAI", key: "name", width: 30 },
			{ header: "TIPE", key: "type", width: 10 },
			{ header: "STATUS", key: "status", width: 16 },
			{ header: "PERANGKAT", key: "device", width: 24 },
			{ header: "VERIFIKASI", key: "verified", width: 16 },
		];
		const statusLabel: Record<string, string> = {
			PRESENT: "Tepat Waktu",
			LATE: "Terlambat",
			EARLY_OUT: "Pulang Cepat",
			ABSENT: "Alpa",
		};
		const result = await this.findAll({ ...filter, all: true });
		for (const row of result.data)
			sheet.addRow({
				timestamp: `${timezoneDate(row.timestamp)} ${new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jakarta", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(row.timestamp)}`,
				code: row.employee?.employeeCode ?? "-",
				name: row.employee?.name ?? "-",
				type: row.type === "IN" ? "MASUK" : "KELUAR",
				status: statusLabel[row.status] ?? row.status,
				device: row.device?.name ?? (row.verified ? "Mesin ADMS" : "Manual"),
				verified: row.verified ? "Terverifikasi" : "Manual",
			});
		return workbook;
	}
	async createManualLog(
		employeeId: number,
		timestamp: Date,
		type: "IN" | "OUT",
	) {
		return this.db.transaction(async (tx) => {
			await assertJaspelPeriodMutable(tx, timestamp);
			const [emp] = await tx
				.select({ shiftIds: schema.employees.shiftIds })
				.from(schema.employees)
				.where(eq(schema.employees.id, employeeId));
			const status =
				this.shiftEngine && emp
					? await this.shiftEngine.evaluateAttendance({
							employeeId,
							shiftIds: emp.shiftIds,
							timestamp,
							type,
						})
					: ("PRESENT" as const);
			const [result] = await tx
				.insert(schema.attendanceLogs)
				.values({
					employeeId,
					timestamp,
					type,
					status,
					verified: false,
				})
				.returning();
			return result;
		});
	}
	async remove(id: number) {
		return this.db.transaction(async (tx) => {
			const [log] = await tx
				.select({
					id: schema.attendanceLogs.id,
					timestamp: schema.attendanceLogs.timestamp,
					employeeId: schema.attendanceLogs.employeeId,
				})
				.from(schema.attendanceLogs)
				.where(eq(schema.attendanceLogs.id, id));
			if (!log) throw new ApiError(404, "Attendance log not found");
			await assertJaspelPeriodMutable(tx, log.timestamp);
			await tx
				.delete(schema.attendanceLogs)
				.where(eq(schema.attendanceLogs.id, id));
			return { success: true };
		});
	}
	async removeByDate(employeeId: number, dateStr: string) {
		const start = new Date(`${dateStr}T00:00:00.000+07:00`);
		const end = new Date(`${dateStr}T23:59:59.999+07:00`);
		return this.db.transaction(async (tx) => {
			await assertJaspelPeriodMutable(tx, start);
			const deleted = await tx
				.delete(schema.attendanceLogs)
				.where(
					and(
						eq(schema.attendanceLogs.employeeId, employeeId),
						gte(schema.attendanceLogs.timestamp, start),
						lte(schema.attendanceLogs.timestamp, end),
					),
				)
				.returning({ id: schema.attendanceLogs.id });
			return { count: deleted.length };
		});
	}
	async getStats() {
		const todayStr = timezoneDate(new Date());
		const [ty = 2026, tm = 1, td = 1] = todayStr.split("-").map(Number);
		const shiftDayStr = (offsetDays: number) =>
			new Date(Date.UTC(ty, tm - 1, td + offsetDays))
				.toISOString()
				.slice(0, 10);
		const todayStart = new Date(`${todayStr}T00:00:00.000+07:00`);
		const todayEnd = new Date(`${todayStr}T23:59:59.999+07:00`);
		const [totalEmployees] = await this.db
			.select({ count: count() })
			.from(schema.employees)
			.where(eq(schema.employees.isActive, true));
		const logs = await this.db
			.select({
				employeeId: schema.attendanceLogs.employeeId,
				status: schema.attendanceLogs.status,
				type: schema.attendanceLogs.type,
			})
			.from(schema.attendanceLogs)
			.where(
				and(
					gte(schema.attendanceLogs.timestamp, todayStart),
					lte(schema.attendanceLogs.timestamp, todayEnd),
				),
			);
		const devices = await this.db.select().from(schema.devices);
		const weeklyTrend = [];
		const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
		for (let i = 6; i >= 0; i--) {
			const dayStr = shiftDayStr(-i);
			const start = new Date(`${dayStr}T00:00:00.000+07:00`);
			const end = new Date(`${dayStr}T23:59:59.999+07:00`);
			const rows = await this.db
				.select({
					employeeId: schema.attendanceLogs.employeeId,
					status: schema.attendanceLogs.status,
					type: schema.attendanceLogs.type,
				})
				.from(schema.attendanceLogs)
				.where(
					and(
						gte(schema.attendanceLogs.timestamp, start),
						lte(schema.attendanceLogs.timestamp, end),
					),
				);
			const dayPresentEmployees = new Set(rows.map((r) => r.employeeId)).size;
			const dayLateEmployees = new Set(
				rows
					.filter((r) => r.type === "IN" && r.status === "LATE")
					.map((r) => r.employeeId),
			).size;
			const totalEmp = totalEmployees?.count ?? 0;
			weeklyTrend.push({
				name: days[weekdayFromDateStr(dayStr)],
				present: dayPresentEmployees,
				late: dayLateEmployees,
				absent: Math.max(0, totalEmp - dayPresentEmployees),
			});
		}
		return {
			totalEmployees: totalEmployees?.count ?? 0,
			presentToday: new Set(logs.map((l) => l.employeeId)).size,
			lateToday: new Set(
				logs
					.filter((l) => l.type === "IN" && l.status === "LATE")
					.map((l) => l.employeeId),
			).size,
			devicesOnline: devices.filter((d) => d.isOnline).length,
			devicesTotal: devices.length,
			weeklyTrend,
		};
	}
}

export type LeaveFilter = {
	employeeId?: number;
	page?: number;
	limit?: number;
	search?: string;
};
// Default batas cuti ASN/PNS (PP No. 11/2017 jo. PP No. 17/2020 & PerBKN No. 24/2017 jo. PerBKN No. 7/2021)
export const DEFAULT_LEAVE_QUOTAS = {
	annual: 12,
	sick: 14,
	permission: 30,
	maternity: 90,
} as const;

export interface LeaveQuotas {
	annual: number;
	sick: number;
	permission: number;
	maternity: number;
}

const LEAVE_QUOTA_KEYS: Record<keyof LeaveQuotas, string> = {
	annual: "LEAVE_QUOTA_ANNUAL",
	sick: "LEAVE_QUOTA_SICK",
	permission: "LEAVE_QUOTA_PERMISSION",
	maternity: "LEAVE_QUOTA_MATERNITY",
};

function parseUtcDate(dateStr: string) {
	const [y, m, d] = dateStr.split("-").map(Number);
	if (!y || !m || !d) return null;
	return Date.UTC(y, m - 1, d);
}

export function countLeaveDaysInYear(
	startDate: string,
	endDate: string,
	year?: number,
) {
	const startMs = parseUtcDate(startDate);
	const endMs = parseUtcDate(endDate);
	if (startMs === null || endMs === null || startMs > endMs) return 0;
	const clampedStart =
		year !== undefined ? Math.max(startMs, Date.UTC(year, 0, 1)) : startMs;
	const clampedEnd =
		year !== undefined ? Math.min(endMs, Date.UTC(year, 11, 31)) : endMs;
	if (clampedStart > clampedEnd) return 0;
	return Math.floor((clampedEnd - clampedStart) / 86_400_000) + 1;
}

export function summarizeEmployeeLeaves(
	employees: Array<{
		id: number;
		name: string;
		employeeCode: string;
		department: string | null;
	}>,
	leaveRows: Array<{
		employeeId: number;
		type: string;
		startDate: string;
		endDate: string;
		status: string;
	}>,
	year: number,
	quotas: LeaveQuotas = DEFAULT_LEAVE_QUOTAS,
) {
	const usage = new Map<
		number,
		{
			annual: number;
			sick: number;
			permission: number;
			maternity: number;
			other: number;
		}
	>();
	for (const leave of leaveRows) {
		if (leave.status !== "APPROVED") continue;
		const days = countLeaveDaysInYear(leave.startDate, leave.endDate, year);
		if (days <= 0) continue;
		const bucket = usage.get(leave.employeeId) ?? {
			annual: 0,
			sick: 0,
			permission: 0,
			maternity: 0,
			other: 0,
		};
		if (leave.type === "ANNUAL") bucket.annual += days;
		else if (leave.type === "SICK") bucket.sick += days;
		else if (leave.type === "PERMISSION") bucket.permission += days;
		else if (leave.type === "MATERNITY") bucket.maternity += days;
		else bucket.other += days;
		usage.set(leave.employeeId, bucket);
	}
	return employees.map((emp) => {
		const used = usage.get(emp.id) ?? {
			annual: 0,
			sick: 0,
			permission: 0,
			maternity: 0,
			other: 0,
		};
		const totalLeaveUsed =
			used.annual + used.permission + used.maternity + used.other;
		return {
			employeeId: emp.id,
			name: emp.name,
			employeeCode: emp.employeeCode,
			department: emp.department ?? "",
			annualUsed: used.annual,
			annualLimit: quotas.annual,
			annualRemaining: quotas.annual - used.annual,
			sickUsed: used.sick,
			sickLimit: quotas.sick,
			sickRemaining: quotas.sick - used.sick,
			permissionUsed: used.permission,
			permissionLimit: quotas.permission,
			maternityUsed: used.maternity,
			maternityLimit: quotas.maternity,
			otherUsed: used.other,
			totalLeaveUsed,
			totalAllUsed: totalLeaveUsed + used.sick,
		};
	});
}

export class LeavesService {
	constructor(
		private db: Db,
		private settings?: SettingsService,
	) {}
	async getQuotas(): Promise<LeaveQuotas> {
		if (!this.settings) return { ...DEFAULT_LEAVE_QUOTAS };
		const entries = await Promise.all(
			(Object.keys(LEAVE_QUOTA_KEYS) as Array<keyof LeaveQuotas>).map(
				async (field) => {
					const raw = await this.settings!.get(LEAVE_QUOTA_KEYS[field]);
					const parsed = raw !== null ? Number.parseInt(raw, 10) : Number.NaN;
					const valid =
						Number.isInteger(parsed) && parsed >= 0 && parsed <= 366;
					return [field, valid ? parsed : DEFAULT_LEAVE_QUOTAS[field]] as const;
				},
			),
		);
		return Object.fromEntries(entries) as unknown as LeaveQuotas;
	}
	async updateQuotas(quotas: LeaveQuotas): Promise<LeaveQuotas> {
		if (!this.settings)
			throw new ApiError(500, "Settings service is unavailable");
		await this.settings.setBulk({
			LEAVE_QUOTA_ANNUAL: String(quotas.annual),
			LEAVE_QUOTA_SICK: String(quotas.sick),
			LEAVE_QUOTA_PERMISSION: String(quotas.permission),
			LEAVE_QUOTA_MATERNITY: String(quotas.maternity),
		});
		return quotas;
	}
	async getSummary(
		filter: { year?: number; employeeId?: number; search?: string } = {},
	) {
		const year = filter.year ?? new Date().getFullYear();
		const yearStart = `${year}-01-01`;
		const yearEnd = `${year}-12-31`;
		const empWhere = and(
			eq(schema.employees.isActive, true),
			filter.employeeId
				? eq(schema.employees.id, filter.employeeId)
				: undefined,
			filter.search
				? or(
						ilike(schema.employees.name, `%${filter.search}%`),
						ilike(schema.employees.employeeCode, `%${filter.search}%`),
					)
				: undefined,
		);
		const [employees, leaveRows, quotas] = await Promise.all([
			this.db
				.select({
					id: schema.employees.id,
					name: schema.employees.name,
					employeeCode: schema.employees.employeeCode,
					department: schema.employees.department,
				})
				.from(schema.employees)
				.where(empWhere)
				.orderBy(asc(schema.employees.name)),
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
						lte(schema.leaves.startDate, yearEnd),
						gte(schema.leaves.endDate, yearStart),
						filter.employeeId
							? eq(schema.leaves.employeeId, filter.employeeId)
							: undefined,
					),
				),
			this.getQuotas(),
		]);
		return {
			year,
			quotas,
			summary: summarizeEmployeeLeaves(employees, leaveRows, year, quotas),
		};
	}
	async findAll(filter: LeaveFilter = {}) {
		const pagination = normalizePageParams(filter);
		const conditions: SQL[] = [];
		if (filter.employeeId)
			conditions.push(eq(schema.leaves.employeeId, filter.employeeId));
		if (filter.search)
			conditions.push(
				or(
					ilike(schema.employees.name, `%${filter.search}%`),
					ilike(schema.employees.employeeCode, `%${filter.search}%`),
				) as SQL,
			);
		const where = conditions.length ? and(...conditions) : undefined;
		const query = this.db
			.select({
				id: schema.leaves.id,
				employeeId: schema.leaves.employeeId,
				type: schema.leaves.type,
				startDate: schema.leaves.startDate,
				endDate: schema.leaves.endDate,
				reason: schema.leaves.reason,
				status: schema.leaves.status,
				createdAt: schema.leaves.createdAt,
				employee: {
					name: schema.employees.name,
					employeeCode: schema.employees.employeeCode,
				},
			})
			.from(schema.leaves)
			.leftJoin(
				schema.employees,
				eq(schema.leaves.employeeId, schema.employees.id),
			)
			.where(where)
			.orderBy(desc(schema.leaves.createdAt));
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.leaves)
			.leftJoin(
				schema.employees,
				eq(schema.leaves.employeeId, schema.employees.id),
			)
			.where(where);
		const rows = await query.limit(pagination.limit).offset(pagination.offset);
		return {
			data: rows.map((row) => ({
				...row,
				days: countLeaveDaysInYear(row.startDate, row.endDate),
			})),
			meta: createPageMeta(total, pagination),
		};
	}
	async create(data: typeof schema.leaves.$inferInsert) {
		if (data.startDate > data.endDate)
			throw new ApiError(400, "startDate must not be after endDate");
		return this.db.transaction(async (tx) => {
			await assertJaspelPeriodMutable(tx, data.startDate);
			await assertJaspelPeriodMutable(tx, data.endDate);
			const overlap = await tx
				.select({ id: schema.leaves.id })
				.from(schema.leaves)
				.where(
					and(
						eq(schema.leaves.employeeId, data.employeeId),
						inArray(schema.leaves.status, ["PENDING", "APPROVED"]),
						lte(schema.leaves.startDate, data.endDate),
						gte(schema.leaves.endDate, data.startDate),
					),
				)
				.limit(1);
			if (overlap.length)
				throw new ApiError(409, "Leave period overlaps an existing request");
			const [result] = await tx.insert(schema.leaves).values(data).returning();
			return result;
		});
	}
	async setStatus(
		id: number,
		userId: number,
		status: "APPROVED" | "REJECTED",
		rejectionReason?: string,
	) {
		if (status === "REJECTED" && !rejectionReason?.trim())
			throw new ApiError(400, "Alasan penolakan wajib diisi");
		return this.db.transaction(async (tx) => {
			const [leave] = await tx
				.select({
					startDate: schema.leaves.startDate,
					endDate: schema.leaves.endDate,
				})
				.from(schema.leaves)
				.where(eq(schema.leaves.id, id));
			if (!leave) throw new ApiError(404, "Leave not found");
			await assertJaspelPeriodMutable(tx, leave.startDate);
			await assertJaspelPeriodMutable(tx, leave.endDate);
			const [result] = await tx
				.update(schema.leaves)
				.set({
					status,
					approvedBy: userId,
					rejectionReason: status === "REJECTED" ? rejectionReason : null,
					updatedAt: new Date(),
				})
				.where(
					and(eq(schema.leaves.id, id), eq(schema.leaves.status, "PENDING")),
				)
				.returning();
			if (!result)
				throw new ApiError(404, "Leave not found or already processed");
			return result;
		});
	}
	async remove(id: number) {
		return this.db.transaction(async (tx) => {
			const [leave] = await tx
				.select({
					startDate: schema.leaves.startDate,
					endDate: schema.leaves.endDate,
				})
				.from(schema.leaves)
				.where(eq(schema.leaves.id, id));
			if (!leave) throw new ApiError(404, "Leave not found");
			await assertJaspelPeriodMutable(tx, leave.startDate);
			await assertJaspelPeriodMutable(tx, leave.endDate);
			const [result] = await tx
				.delete(schema.leaves)
				.where(eq(schema.leaves.id, id))
				.returning();
			if (!result) throw new ApiError(404, "Leave not found");
			return { message: "Leave deleted" };
		});
	}
}

export function matchesEmployeeCode(
	storedCode: string,
	providedCode: string,
): boolean {
	const a = Buffer.from(storedCode.trim().toLowerCase(), "utf8");
	const b = Buffer.from(providedCode.trim().toLowerCase(), "utf8");
	if (a.length === 0 || a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

export function buildPublicSelfCheckPayload(input: {
	institutionName: string;
	employee: {
		id: number;
		name: string;
		department: string | null;
		position: string | null;
	};
	todayDate: string;
	todayEntry: {
		date: string;
		isWorkDay: boolean;
		isHoliday: boolean;
		shiftName: string | null;
		shiftStart: string | null;
		shiftEnd: string | null;
		clockIn: string | null;
		clockOut: string | null;
		status: string;
		lateMinutes: number;
		earlyOutMinutes: number;
	} | null;
	shifts: Array<{
		id: number;
		name: string;
		startTime: string;
		endTime: string;
		isOvernight: boolean;
		isFlexible: boolean;
		daysOfWeek: number[];
	}>;
	month: number;
	year: number;
	monthlyRecap?: {
		totalPresent: number;
		totalLate: number;
		totalAbsent: number;
		totalLeave: number;
		totalLateMinutesSum?: number;
		totalEarlyOutMinutesSum?: number;
		days: Array<{
			date: string;
			isWorkDay: boolean;
			isHoliday: boolean;
			shiftName: string | null;
			clockIn: string | null;
			clockOut: string | null;
			status: string;
			lateMinutes: number;
			earlyOutMinutes: number;
		}>;
	};
}) {
	const recapDays = input.monthlyRecap?.days ?? [];
	const penalty = computePenalty(
		{
			totalLateMinutesSum: input.monthlyRecap?.totalLateMinutesSum,
			totalEarlyOutMinutesSum: input.monthlyRecap?.totalEarlyOutMinutesSum,
			totalAbsent: input.monthlyRecap?.totalAbsent ?? 0,
			totalLeave: input.monthlyRecap?.totalLeave ?? 0,
			days: recapDays,
		},
		input.todayDate,
	);
	// Privacy contract: strictly omit Jaspel figures, employeeCode/NIP, and photoUrl
	return {
		institutionName: input.institutionName,
		employee: {
			id: input.employee.id,
			name: input.employee.name,
			department: input.employee.department ?? null,
			position: input.employee.position ?? null,
		},
		today: {
			date: input.todayDate,
			status: input.todayEntry?.status ?? "-",
			isWorkDay: input.todayEntry?.isWorkDay ?? false,
			isHoliday: input.todayEntry?.isHoliday ?? false,
			shiftName: input.todayEntry?.shiftName ?? null,
			shiftStart: input.todayEntry?.shiftStart ?? null,
			shiftEnd: input.todayEntry?.shiftEnd ?? null,
			clockIn: input.todayEntry?.clockIn ?? null,
			clockOut: input.todayEntry?.clockOut ?? null,
			lateMinutes: input.todayEntry?.lateMinutes ?? 0,
			earlyOutMinutes: input.todayEntry?.earlyOutMinutes ?? 0,
		},
		shifts: input.shifts.map((shift) => ({
			id: shift.id,
			name: shift.name,
			startTime: shift.startTime,
			endTime: shift.endTime,
			isOvernight: shift.isOvernight,
			isFlexible: shift.isFlexible,
			daysOfWeek: shift.daysOfWeek,
		})),
		monthlyRecap: {
			month: input.month,
			year: input.year,
			totalPresent: input.monthlyRecap?.totalPresent ?? 0,
			totalLate: input.monthlyRecap?.totalLate ?? 0,
			totalAbsent: input.monthlyRecap?.totalAbsent ?? 0,
			totalLeave: input.monthlyRecap?.totalLeave ?? 0,
			penalty,
			days: recapDays.map((day) => ({
				date: day.date,
				isWorkDay: day.isWorkDay,
				isHoliday: day.isHoliday,
				shiftName: day.shiftName,
				clockIn: day.clockIn,
				clockOut: day.clockOut,
				status: day.status,
				lateMinutes: day.lateMinutes,
				earlyOutMinutes: day.earlyOutMinutes,
			})),
		},
	};
}

export const DEFAULT_INSTITUTION_NAME = "Puskesmas & Layanan Kesehatan";
const SECRET_KEYS = new Set([
	"TELEGRAM_TOKEN",
	"HOLIDAY_API_KEY",
	"OPENWA_API_KEY",
	"OPENWA_WEBHOOK_SECRET",
]);
const SETTING_KEYS = new Set([
	"INSTITUTION_NAME",
	"TELEGRAM_TOKEN",
	"TELEGRAM_CHAT_ID",
	"TELEGRAM_NOTIFY_ATTENDANCE",
	"TELEGRAM_NOTIFY_DEVICE_OFFLINE",
	"OPENWA_ENABLED",
	"OPENWA_API_URL",
	"OPENWA_SESSION_ID",
	"OPENWA_API_KEY",
	"OPENWA_WEBHOOK_SECRET",
	"OPENWA_WEBHOOK_URL",
	"OPENWA_GROUP_ID",
	"OPENWA_NOTIFY_ATTENDANCE_GROUP",
	"OPENWA_NOTIFY_ATTENDANCE_EMPLOYEE",
	"OPENWA_NOTIFY_DEVICE_OFFLINE",
	"OPENWA_NOTIFY_DAILY_REPORT",
	"OPENWA_NOTIFY_LEAVE",
	"OPENWA_NOTIFY_MISSING_CLOCKIN",
	"OPENWA_REMINDER_TIME",
	"OPENWA_NOTIFY_MISSING_CLOCKOUT",
	"OPENWA_CLOCKOUT_REMINDER_TIME",
	"OPENWA_ANTIBAN_ENABLED",
	"OPENWA_ANTIBAN_MIN_DELAY_SEC",
	"OPENWA_ANTIBAN_MAX_DELAY_SEC",
	"OPENWA_ANTIBAN_MAX_PER_HOUR",
	"OPENWA_ANTIBAN_MAX_PER_DAY",
	"OPENWA_ANTIBAN_BATCH_SIZE",
	"OPENWA_ANTIBAN_BATCH_PAUSE_SEC",
	"OPENWA_ANTIBAN_RECIPIENT_COOLDOWN_SEC",
	"OPENWA_ANTIBAN_QUIET_START",
	"OPENWA_ANTIBAN_QUIET_END",
	"OPENWA_ANTIBAN_CHECK_NUMBER",
	"OPENWA_ANTIBAN_TYPING",
	"OPENWA_ANTIBAN_VARIATION",
	"HOLIDAY_API_URL",
	"HOLIDAY_API_KEY",
	"LEAVE_QUOTA_ANNUAL",
	"LEAVE_QUOTA_SICK",
	"LEAVE_QUOTA_PERMISSION",
	"LEAVE_QUOTA_MATERNITY",
]);
export class SettingsService {
	constructor(private db: Db) {}
	async getInstitutionName() {
		const value = (await this.get("INSTITUTION_NAME"))?.trim();
		return value || DEFAULT_INSTITUTION_NAME;
	}
	async getAll() {
		return (await this.db.select().from(schema.settings)).map((setting) => ({
			...setting,
			value:
				SECRET_KEYS.has(setting.key) && setting.value
					? "********"
					: setting.value,
		}));
	}
	async get(key: string) {
		const [result] = await this.db
			.select()
			.from(schema.settings)
			.where(eq(schema.settings.key, key));
		return result?.value ?? null;
	}
	async setBulk(data: Record<string, string>) {
		for (const [key, value] of Object.entries(data)) {
			if (!SETTING_KEYS.has(key))
				throw new ApiError(400, `Unknown setting: ${key}`);
			if (SECRET_KEYS.has(key) && (!value || value === "********")) continue;
			await this.db
				.insert(schema.settings)
				.values({ key, value })
				.onConflictDoUpdate({
					target: schema.settings.key,
					set: { value, updatedAt: new Date() },
				});
		}
		return { message: "Settings updated" };
	}
}

export class HolidaysService {
	constructor(
		private db: Db,
		private settings: SettingsService,
		private logger: Logger = console,
	) {}
	async findAll(
		filter: { page?: number; limit?: number; search?: string } = {},
	) {
		const pagination = normalizePageParams(filter);
		const where = filter.search
			? ilike(schema.holidays.name, `%${filter.search}%`)
			: undefined;
		const query = this.db
			.select()
			.from(schema.holidays)
			.where(where)
			.orderBy(asc(schema.holidays.date));
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.holidays)
			.where(where);
		return {
			data: pagination
				? await query.limit(pagination.limit).offset(pagination.offset)
				: await query,
			meta: createPageMeta(
				total,
				pagination ?? { page: 1, limit: Math.max(total, 1), offset: 0 },
			),
		};
	}
	async create(data: CreateHoliday) {
		const [result] = await this.db
			.insert(schema.holidays)
			.values(data)
			.returning();
		return result;
	}
	async update(id: number, data: UpdateHoliday) {
		const [result] = await this.db
			.update(schema.holidays)
			.set({ ...data, updatedAt: new Date() })
			.where(eq(schema.holidays.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Holiday with ID ${id} not found`);
		return result;
	}
	async remove(id: number) {
		const [result] = await this.db
			.delete(schema.holidays)
			.where(eq(schema.holidays.id, id))
			.returning();
		if (!result) throw new ApiError(404, `Holiday with ID ${id} not found`);
		return { message: "Holiday deleted successfully" };
	}
	async syncFromExternal(year = new Date().getFullYear()) {
		const configured = await this.settings.get("HOLIDAY_API_URL");
		const url = new URL(
			(configured || "https://balasai.id/api/v1/holidays?year={year}").replace(
				"{year}",
				String(year),
			),
		);
		if (
			url.protocol !== "https:" ||
			!["balasai.id", "use.api.co.id", "api.co.id"].includes(url.hostname)
		)
			throw new ApiError(400, "Holiday API host is not allowed");
		if (!url.searchParams.has("year"))
			url.searchParams.set("year", String(year));
		const headers: Record<string, string> = {};
		const apiKey =
			(await this.settings.get("HOLIDAY_API_KEY")) ||
			process.env.HOLIDAY_API_KEY;
		if (
			apiKey &&
			(url.hostname === "use.api.co.id" || url.hostname === "api.co.id")
		)
			headers["x-api-co-id"] = apiKey;
		this.logger.log(`Syncing holidays from ${url.origin}`);
		const response = await fetch(url, {
			headers,
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok)
			throw new ApiError(
				400,
				`Gagal mengambil data hari libur (${response.status})`,
			);
		const json = (await response.json()) as { data?: unknown } | unknown[];
		const rows = Array.isArray(json) ? json : json.data;
		if (!Array.isArray(rows))
			throw new ApiError(400, "Format respons hari libur tidak dikenali");
		let synced = 0;
		for (const item of rows as Record<string, unknown>[]) {
			// BalasAI: { tanggal, keterangan } | api.co.id: { date, name, type, is_national_holiday }
			const rawDate = (item.tanggal ?? item.date) as string | undefined;
			const name = (item.keterangan ?? item.name) as string | undefined;
			if (!rawDate || !name) continue;
			const dateMatch = rawDate.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
			if (!dateMatch) continue;
			const date = `${dateMatch[1]}-${dateMatch[2]!.padStart(2, "0")}-${dateMatch[3]!.padStart(2, "0")}`;
			if (
				item.is_national_holiday !== undefined &&
				!item.is_national_holiday &&
				item.type !== "Joint Holiday"
			)
				continue;
			const isCutiBersama =
				item.type === "Joint Holiday" || name.startsWith("Cuti Bersama");
			const inserted = await this.db
				.insert(schema.holidays)
				.values({
					date,
					name,
					description: `${isCutiBersama ? "Cuti Bersama" : "Hari Libur Nasional"} (sync otomatis)`,
				})
				.onConflictDoNothing({ target: schema.holidays.date })
				.returning({ id: schema.holidays.id });
			synced += inserted.length;
		}
		return { synced };
	}
}

function parseTime(value: string) {
	const [h = "0", m = "0"] = value.split(":");
	return Number(h) * 60 + Number(m);
}
const jakartaTime = new Intl.DateTimeFormat("en-GB", {
	timeZone: "Asia/Jakarta",
	hour: "2-digit",
	minute: "2-digit",
	hour12: false,
});
const jakartaDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Asia/Jakarta",
});
function formatTime(value: Date) {
	return jakartaTime.format(value);
}
function timezoneDate(value: Date) {
	return jakartaDate.format(value);
}
function scanMinutes(value: Date) {
	return parseTime(formatTime(value));
}
function weekdayFromDateStr(dateStr: string) {
	const [y = 0, m = 1, d = 1] = dateStr.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
export interface ShiftWindowConfig {
	startTime: string;
	endTime: string;
	minInTime?: string | null;
	maxLateTime?: string | null;
	minOutTime?: string | null;
	maxOutTime?: string | null;
}
export function resolveShiftDayLogs<
	T extends { id: number; timestamp: Date; type?: string | null },
>(
	dayLogs: T[],
	shift: ShiftWindowConfig | null,
): { inLog: T | undefined; outLog: T | undefined } {
	if (!shift || !dayLogs.length) {
		return { inLog: undefined, outLog: undefined };
	}
	const sortedLogs = [...dayLogs].sort(
		(a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
	);
	const startMinutes = parseTime(shift.startTime);
	const endMinutes = parseTime(shift.endTime);
	const midpoint = Math.floor((startMinutes + endMinutes) / 2);
	const inStart = shift.minInTime ? parseTime(shift.minInTime) : 0;
	const inEnd = shift.maxLateTime ? parseTime(shift.maxLateTime) : midpoint;
	const outStart = shift.minOutTime ? parseTime(shift.minOutTime) : midpoint;
	const outEnd = shift.maxOutTime ? parseTime(shift.maxOutTime) : 1439;

	const inCandidates = sortedLogs.filter((log) => {
		const scan = scanMinutes(log.timestamp);
		return scan >= inStart && scan <= inEnd;
	});
	const outCandidates = sortedLogs.filter((log) => {
		const scan = scanMinutes(log.timestamp);
		return scan >= outStart && scan <= outEnd;
	});

	let inLog = inCandidates[0];
	let outLog = outCandidates[outCandidates.length - 1];

	if (inLog && outLog && inLog.id === outLog.id) {
		const scanTime = scanMinutes(inLog.timestamp);
		if (scanTime < midpoint) {
			outLog = undefined;
		} else if (scanTime > midpoint) {
			inLog = undefined;
		} else if (inLog.type === "OUT") {
			inLog = undefined;
		} else {
			outLog = undefined;
		}
	}

	return { inLog, outLog };
}
export function selectBestShiftForDay<
	TLog extends { id: number; timestamp: Date; type?: string | null },
	TShift extends ShiftWindowConfig,
>(dayLogs: TLog[], candidateShifts: TShift[]) {
	let shift: TShift | null = candidateShifts[0] ?? null;
	let { inLog, outLog } = resolveShiftDayLogs(dayLogs, shift);
	if (candidateShifts.length <= 1 || !dayLogs.length) {
		return { shift, inLog, outLog };
	}
	const distance = (
		matched: { inLog: TLog | undefined; outLog: TLog | undefined },
		candidate: TShift,
	) => {
		let total = 0;
		if (matched.inLog) {
			total += Math.abs(
				scanMinutes(matched.inLog.timestamp) - parseTime(candidate.startTime),
			);
		}
		if (matched.outLog) {
			total += Math.abs(
				scanMinutes(matched.outLog.timestamp) - parseTime(candidate.endTime),
			);
		}
		return total;
	};
	let bestScore = (inLog ? 1 : 0) + (outLog ? 1 : 0);
	let bestDistance = shift ? distance({ inLog, outLog }, shift) : Infinity;
	for (const candidate of candidateShifts.slice(1)) {
		const matched = resolveShiftDayLogs(dayLogs, candidate);
		const score = (matched.inLog ? 1 : 0) + (matched.outLog ? 1 : 0);
		const dist = distance(matched, candidate);
		if (
			score > bestScore ||
			(score === bestScore && score > 0 && dist < bestDistance)
		) {
			shift = candidate;
			inLog = matched.inLog;
			outLog = matched.outLog;
			bestScore = score;
			bestDistance = dist;
		}
	}
	return { shift, inLog, outLog };
}
export function evaluateRecapDay(input: {
	dateStr: string;
	todayStr: string;
	isWorkDay: boolean;
	hasApprovedLeave: boolean;
	inLog?: { timestamp: Date };
	outLog?: { timestamp: Date };
	shift: {
		startTime: string;
		endTime: string;
		toleranceMinutes: number;
		earlyOutTolerance: number;
	} | null;
}) {
	const { inLog, outLog, shift } = input;
	let status = "-";
	let lateMinutes = 0;
	let earlyOutMinutes = 0;
	let isLate = false;
	let isEarlyOut = false;
	let presentInc = 0;
	let absentInc = 0;
	let leaveInc = 0;

	if (!input.isWorkDay) {
		status = "-";
	} else if (inLog || outLog) {
		if (inLog && shift) {
			const scan = scanMinutes(inLog.timestamp);
			const cutoff = parseTime(shift.startTime) + shift.toleranceMinutes;
			if (scan > cutoff) {
				isLate = true;
				lateMinutes = scan - cutoff;
			}
		}
		if (outLog && shift) {
			const scan = scanMinutes(outLog.timestamp);
			const limit = parseTime(shift.endTime) - shift.earlyOutTolerance;
			if (scan < limit) {
				isEarlyOut = true;
				earlyOutMinutes = limit - scan;
			}
		}
		if (isLate) status = "LATE";
		else if (isEarlyOut) status = "EARLY_OUT";
		else status = "PRESENT";
		presentInc = 1;
	} else if (input.dateStr <= input.todayStr && input.hasApprovedLeave) {
		status = "LEAVE";
		leaveInc = 1;
	} else if (input.dateStr < input.todayStr) {
		status = "ABSENT";
		absentInc = 1;
	} else {
		status = input.dateStr === input.todayStr ? "IN_PROGRESS" : "-";
	}

	return {
		status,
		lateMinutes,
		earlyOutMinutes,
		isLate,
		isEarlyOut,
		presentInc,
		absentInc,
		leaveInc,
	};
}
export class ReportsService {
	constructor(private db: DbExecutor) {}
	async getAvailablePeriods() {
		const result = await this.db.execute(
			sql`SELECT DISTINCT EXTRACT(MONTH FROM "timestamp") as month, EXTRACT(YEAR FROM "timestamp") as year FROM attendance_logs ORDER BY year DESC, month DESC`,
		);
		return result.rows.length
			? result.rows.map((row) => ({
					month: Number(row.month),
					year: Number(row.year),
				}))
			: [{ month: new Date().getMonth() + 1, year: new Date().getFullYear() }];
	}
	private async buildDailyRecap(
		month: number,
		year: number,
		filter?: ListFilter & { employeeId?: number; all?: boolean },
	) {
		const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
		const pagination =
			filter && !filter.all ? normalizePageParams(filter) : undefined;
		const employeeWhere = and(
			eq(schema.employees.isActive, true),
			filter?.employeeId
				? eq(schema.employees.id, filter.employeeId)
				: undefined,
			filter?.search
				? or(
						ilike(schema.employees.name, `%${filter.search}%`),
						ilike(schema.employees.employeeCode, `%${filter.search}%`),
					)
				: undefined,
		);
		const employeeQuery = this.db
			.select({
				id: schema.employees.id,
				name: schema.employees.name,
				employeeCode: schema.employees.employeeCode,
				department: schema.employees.department,
				shiftIds: schema.employees.shiftIds,
			})
			.from(schema.employees)
			.where(employeeWhere)
			.orderBy(asc(schema.employees.name));
		const employees = pagination
			? await employeeQuery.limit(pagination.limit).offset(pagination.offset)
			: await employeeQuery;
		if (!employees.length) return [];
		const employeeIds = employees.map((employee) => employee.id);
		const shifts = await this.db.select().from(schema.shifts);
		const shiftAssignments = await this.db
			.select()
			.from(schema.employeeShiftAssignments)
			.where(inArray(schema.employeeShiftAssignments.employeeId, employeeIds));
		const monthPad = String(month).padStart(2, "0");
		const dayPad = String(daysInMonth).padStart(2, "0");
		const logs = await this.db
			.select()
			.from(schema.attendanceLogs)
			.where(
				and(
					between(
						schema.attendanceLogs.timestamp,
						new Date(`${year}-${monthPad}-01T00:00:00+07:00`),
						new Date(`${year}-${monthPad}-${dayPad}T23:59:59.999+07:00`),
					),
					inArray(schema.attendanceLogs.employeeId, employeeIds),
				),
			);
		const holidays = new Set(
			(
				await this.db
					.select()
					.from(schema.holidays)
					.where(
						between(
							schema.holidays.date,
							`${year}-${String(month).padStart(2, "0")}-01`,
							`${year}-${String(month).padStart(2, "0")}-${daysInMonth}`,
						),
					)
			).map((h) => h.date),
		);
		const leaves = await this.db
			.select()
			.from(schema.leaves)
			.where(
				and(
					eq(schema.leaves.status, "APPROVED"),
					inArray(schema.leaves.employeeId, employeeIds),
				),
			);
		const todayStr = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Jakarta",
		}).format(new Date());
		return employees.map((employee) => {
			let totalPresent = 0,
				totalLate = 0,
				totalEarlyOut = 0,
				totalAbsent = 0,
				totalLeave = 0,
				totalLateMinutesSum = 0,
				totalEarlyOutMinutesSum = 0;
			const days = [];
			for (let day = 1; day <= daysInMonth; day++) {
				const dateStr = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
				const weekday = weekdayFromDateStr(dateStr);
				const employeeAssignments = shiftAssignments.filter(
					(assignment) => assignment.employeeId === employee.id,
				);
				const datedShiftIds = employeeAssignments
					.filter(
						(assignment) =>
							assignment.startDate <= dateStr &&
							(!assignment.endDate || assignment.endDate >= dateStr),
					)
					.map((assignment) => assignment.shiftId);
				const applicableShiftIds = datedShiftIds.length
					? datedShiftIds
					: employee.shiftIds;
				const candidateShifts = shifts
					.filter(
						(s) =>
							applicableShiftIds.includes(s.id) &&
							s.isActive &&
							s.workDays.includes(weekday) &&
							(!s.effectiveFrom || dateStr >= s.effectiveFrom) &&
							(!s.effectiveTo || dateStr <= s.effectiveTo),
					)
					.sort(
						(a, b) =>
							(b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? "") ||
							a.id - b.id,
					);
				const dayLogs = logs
					.filter(
						(log) =>
							log.employeeId === employee.id &&
							timezoneDate(log.timestamp) === dateStr,
					)
					.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());

				const { shift, inLog, outLog } = selectBestShiftForDay(
					dayLogs,
					candidateShifts,
				);
				const isHoliday = holidays.has(dateStr),
					isWorkDay = Boolean(shift) && !isHoliday;
				const hasApprovedLeave = leaves.some(
					(leave) =>
						leave.employeeId === employee.id &&
						dateStr >= leave.startDate &&
						dateStr <= leave.endDate,
				);
				const evaluated = evaluateRecapDay({
					dateStr,
					todayStr,
					isWorkDay,
					hasApprovedLeave,
					inLog,
					outLog,
					shift,
				});
				const { status, lateMinutes, earlyOutMinutes, isLate, isEarlyOut } =
					evaluated;
				totalPresent += evaluated.presentInc;
				if (isLate) totalLate++;
				if (isEarlyOut) totalEarlyOut++;
				totalAbsent += evaluated.absentInc;
				totalLeave += evaluated.leaveInc;
				totalLateMinutesSum += lateMinutes;
				totalEarlyOutMinutesSum += earlyOutMinutes;
				days.push({
					date: dateStr,
					isWorkDay,
					isHoliday,
					shiftId: shift?.id ?? null,
					shiftName: shift?.name ?? null,
					shiftStart: shift?.startTime ?? null,
					shiftEnd: shift?.endTime ?? null,
					clockIn: inLog ? formatTime(inLog.timestamp) : null,
					clockOut: outLog ? formatTime(outLog.timestamp) : null,
					inLogId: inLog?.id ?? null,
					outLogId: outLog?.id ?? null,
					status,
					lateMinutes,
					earlyOutMinutes,
				});
			}
			const matchedShiftNames = Array.from(
				new Set(
					days.map((d) => d.shiftName).filter((n): n is string => Boolean(n)),
				),
			);
			return {
				id: employee.id,
				name: employee.name,
				employeeCode: employee.employeeCode,
				department: employee.department ?? "",
				shiftName:
					matchedShiftNames.join(", ") ||
					shifts
						.filter(
							(s) =>
								(shiftAssignments.some(
									(assignment) => assignment.employeeId === employee.id,
								)
									? shiftAssignments.some(
											(assignment) =>
												assignment.employeeId === employee.id &&
												assignment.shiftId === s.id,
										)
									: employee.shiftIds.includes(s.id)) && s.isActive,
						)
						.map((s) => s.name)
						.join(", ") ||
					"-",
				days,
				totalPresent,
				totalLate,
				totalEarlyOut,
				totalAbsent,
				totalLeave,
				totalLateMinutesSum,
				totalEarlyOutMinutesSum,
			};
		});
	}
	buildDailyRecapForCalculation(month: number, year: number) {
		return this.buildDailyRecap(month, year);
	}
	async getDailyRecap(
		month: number,
		year: number,
		filter: ListFilter & { employeeId?: number } = {},
	) {
		const pagination = normalizePageParams(filter);
		const where = and(
			eq(schema.employees.isActive, true),
			filter.employeeId
				? eq(schema.employees.id, filter.employeeId)
				: undefined,
			filter.search
				? or(
						ilike(schema.employees.name, `%${filter.search}%`),
						ilike(schema.employees.employeeCode, `%${filter.search}%`),
					)
				: undefined,
		);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.employees)
			.where(where);
		return {
			data: await this.buildDailyRecap(month, year, filter),
			meta: createPageMeta(total, pagination),
		};
	}
	async getMonthlySummary(
		month: number,
		year: number,
		filter: ListFilter = {},
	) {
		const pagination = normalizePageParams(filter);
		const todayStr = timezoneDate(new Date());
		const allRecaps = await this.buildDailyRecap(month, year, {
			search: filter.search,
			all: true,
		});
		const allRows = allRecaps.map((e) => ({
			id: e.id,
			name: e.name,
			employeeCode: e.employeeCode,
			department: e.department,
			totalPresent: e.totalPresent,
			totalLate: e.totalLate,
			totalAbsent: e.totalAbsent,
			totalLeave: e.totalLeave,
			penalty: computePenalty(e, todayStr),
		}));
		const totals = allRows.reduce(
			(acc, row) => ({
				totalPresent: acc.totalPresent + row.totalPresent,
				totalLate: acc.totalLate + row.totalLate,
				totalAbsent: acc.totalAbsent + row.totalAbsent,
				totalLeave: acc.totalLeave + row.totalLeave,
				totalPenalty: acc.totalPenalty + row.penalty.total,
			}),
			{
				totalPresent: 0,
				totalLate: 0,
				totalAbsent: 0,
				totalLeave: 0,
				totalPenalty: 0,
			},
		);
		return {
			data: allRows.slice(
				pagination.offset,
				pagination.offset + pagination.limit,
			),
			totals,
			meta: createPageMeta(allRows.length, pagination),
		};
	}
	async searchPublicEmployees(query = "") {
		const trimmed = query.trim();
		const where = and(
			eq(schema.employees.isActive, true),
			trimmed ? ilike(schema.employees.name, `%${trimmed}%`) : undefined,
		);
		const rows = await this.db
			.select({
				id: schema.employees.id,
				name: schema.employees.name,
				department: schema.employees.department,
				position: schema.employees.position,
			})
			.from(schema.employees)
			.where(where)
			.orderBy(asc(schema.employees.name))
			.limit(15);
		return rows.map((row) => ({
			id: row.id,
			name: row.name,
			department: row.department ?? null,
			position: row.position ?? null,
		}));
	}
	async verifyEmployeeSelfCheck(input: {
		employeeId: number;
		employeeCode: string;
		month?: number;
		year?: number;
		institutionName: string;
	}) {
		const [employee] = await this.db
			.select({
				id: schema.employees.id,
				name: schema.employees.name,
				employeeCode: schema.employees.employeeCode,
				department: schema.employees.department,
				position: schema.employees.position,
				shiftIds: schema.employees.shiftIds,
				isActive: schema.employees.isActive,
			})
			.from(schema.employees)
			.where(
				and(
					eq(schema.employees.id, input.employeeId),
					eq(schema.employees.isActive, true),
				),
			);
		if (
			!employee ||
			!matchesEmployeeCode(employee.employeeCode, input.employeeCode)
		) {
			throw new ApiError(
				401,
				"Data pegawai atau NIP/kode pegawai tidak cocok.",
			);
		}

		const todayStr = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Jakarta",
		}).format(new Date());
		const todayParts = todayStr.split("-").map(Number);
		const todayYear = todayParts[0] ?? new Date().getFullYear();
		const todayMonth = todayParts[1] ?? new Date().getMonth() + 1;
		const targetMonth = input.month ?? todayMonth;
		const targetYear = input.year ?? todayYear;

		const [monthlyRows, todayRows, allShifts, assignments] = await Promise.all([
			this.buildDailyRecap(targetMonth, targetYear, {
				employeeId: employee.id,
				page: 1,
				limit: 1,
			}),
			targetMonth === todayMonth && targetYear === todayYear
				? Promise.resolve(null)
				: this.buildDailyRecap(todayMonth, todayYear, {
						employeeId: employee.id,
						page: 1,
						limit: 1,
					}),
			this.db.select().from(schema.shifts),
			this.db
				.select()
				.from(schema.employeeShiftAssignments)
				.where(eq(schema.employeeShiftAssignments.employeeId, employee.id)),
		]);

		const monthlyRecap = monthlyRows[0];
		const currentMonthRecap = todayRows ? todayRows[0] : monthlyRecap;
		const todayEntry =
			currentMonthRecap?.days.find((d) => d.date === todayStr) ?? null;

		const datedTodayShiftIds = assignments
			.filter(
				(a) => a.startDate <= todayStr && (!a.endDate || a.endDate >= todayStr),
			)
			.map((a) => a.shiftId);
		const activeShiftIds = new Set<number>(
			datedTodayShiftIds.length
				? datedTodayShiftIds
				: (employee.shiftIds ?? []),
		);
		const employeeShifts = allShifts
			.filter(
				(s) =>
					activeShiftIds.has(s.id) &&
					s.isActive &&
					(!s.effectiveFrom || todayStr >= s.effectiveFrom) &&
					(!s.effectiveTo || todayStr <= s.effectiveTo),
			)
			.map((s) => ({
				id: s.id,
				name: s.name,
				startTime: s.startTime,
				endTime: s.endTime,
				isOvernight: s.endTime < s.startTime,
				isFlexible: false,
				daysOfWeek: s.workDays ?? [],
			}));

		return buildPublicSelfCheckPayload({
			institutionName: input.institutionName,
			employee,
			todayDate: todayStr,
			todayEntry,
			shifts: employeeShifts,
			month: targetMonth,
			year: targetYear,
			monthlyRecap,
		});
	}
	async generateExcel(month: number, year: number) {
		const recaps = await this.buildDailyRecap(month, year);
		const workbook = new Workbook();
		const sheet = workbook.addWorksheet("Laporan Performa", {
			views: [{ showGridLines: false }],
		});

		const C = {
			primary: "FF00647C",
			primaryDark: "FF004E61",
			dark: "FF111C2D",
			gray: "FF6E797E",
			lightBg: "FFF0F3FF",
			green: "FF006C49",
			amber: "FF894E00",
			red: "FFBA1A1A",
			white: "FFFFFFFF",
			border: "FFD2DADE",
		};

		// --- Column widths (7 data + 1 spacer) ---
		sheet.columns = [
			{ width: 30 }, // A: Nama
			{ width: 18 }, // B: NIK
			{ width: 20 }, // C: Departemen
			{ width: 12 }, // D: Hadir
			{ width: 12 }, // E: Telat
			{ width: 12 }, // F: Alpa
			{ width: 12 }, // G: Cuti/Izin
		];

		// --- Title banner (rows 1-3) ---
		sheet.mergeCells("A1:G1");
		const titleCell = sheet.getCell("A1");
		titleCell.value = "LAPORAN PERFORMA PEGAWAI";
		titleCell.font = { size: 16, bold: true, color: { argb: C.white } };
		titleCell.fill = {
			type: "pattern",
			pattern: "solid",
			fgColor: { argb: C.primary },
		};
		titleCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
		sheet.getRow(1).height = 30;

		sheet.mergeCells("A2:G2");
		const subCell = sheet.getCell("A2");
		const monthNames = [
			"Januari",
			"Februari",
			"Maret",
			"April",
			"Mei",
			"Juni",
			"Juli",
			"Agustus",
			"September",
			"Oktober",
			"November",
			"Desember",
		];
		subCell.value = `Periode ${monthNames[month - 1]} ${year} — Analitik Kehadiran & Kedisiplinan`;
		subCell.font = { size: 10, color: { argb: C.white } };
		subCell.fill = {
			type: "pattern",
			pattern: "solid",
			fgColor: { argb: C.primaryDark },
		};
		subCell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
		sheet.getRow(2).height = 20;

		sheet.getRow(3).height = 8; // spacer

		// --- Stat cards (row 4) ---
		const totalEmployees = recaps.length;
		const totalPresentAll = recaps.reduce((s, e) => s + e.totalPresent, 0);
		const totalDaysAll = recaps.reduce(
			(s, e) => s + e.totalPresent + e.totalAbsent + e.totalLeave,
			0,
		);
		const totalLateAll = recaps.reduce((s, e) => s + e.totalLate, 0);
		const totalAbsentAll = recaps.reduce((s, e) => s + e.totalAbsent, 0);
		const avgAttendance =
			totalDaysAll > 0 ? Math.round((totalPresentAll / totalDaysAll) * 100) : 0;
		const absentRate =
			totalDaysAll > 0 ? Math.round((totalAbsentAll / totalDaysAll) * 100) : 0;

		const statCards = [
			{ label: "TOTAL PEGAWAI", value: `${totalEmployees}`, color: C.primary },
			{ label: "RATA-RATA HADIR", value: `${avgAttendance}%`, color: C.green },
			{
				label: "TOTAL TERLAMBAT",
				value: `${totalLateAll} kali`,
				color: C.amber,
			},
			{ label: "TINGKAT ALPA", value: `${absentRate}%`, color: C.red },
		] as const;
		const [cardTotal, cardHadir, cardTelat, cardAlpa] = statCards;
		// 4 cards across A:G
		const cardLayout = [
			{
				range: "A4:B4",
				label: cardTotal.label,
				value: cardTotal.value,
				color: cardTotal.color,
			},
			{
				range: "C4:D4",
				label: cardHadir.label,
				value: cardHadir.value,
				color: cardHadir.color,
			},
			{
				range: "E4:F4",
				label: cardTelat.label,
				value: cardTelat.value,
				color: cardTelat.color,
			},
			{
				range: "G4:G4",
				label: cardAlpa.label,
				value: cardAlpa.value,
				color: cardAlpa.color,
			},
		] as const;
		for (const card of cardLayout) {
			const rangeStart = card.range.split(":")[0]!;
			sheet.mergeCells(card.range);
			const cell = sheet.getCell(rangeStart);
			cell.value = `${card.value}`;
			cell.font = { size: 14, bold: true, color: { argb: C.dark } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.lightBg },
			};
			cell.border = {
				top: { style: "thick", color: { argb: card.color } },
				left: { style: "thin", color: { argb: C.border } },
				right: { style: "thin", color: { argb: C.border } },
				bottom: { style: "thin", color: { argb: C.border } },
			};
			cell.alignment = { vertical: "middle", horizontal: "center" };
		}
		// Label row (row 5)
		const labelLayout = ["A5:B5", "C5:D5", "E5:F5", "G5:G5"] as const;
		const labelVals = [
			cardTotal.label,
			cardHadir.label,
			cardTelat.label,
			cardAlpa.label,
		];
		for (let i = 0; i < labelLayout.length; i++) {
			const range = labelLayout[i]!;
			const rangeStart = range.split(":")[0]!;
			sheet.mergeCells(range);
			const cell = sheet.getCell(rangeStart);
			cell.value = labelVals[i];
			cell.font = { size: 8, color: { argb: C.gray }, bold: true };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.lightBg },
			};
			cell.border = {
				left: { style: "thin", color: { argb: C.border } },
				right: { style: "thin", color: { argb: C.border } },
				bottom: { style: "thin", color: { argb: C.border } },
			};
			cell.alignment = { vertical: "middle", horizontal: "center" };
		}
		sheet.getRow(4).height = 28;
		sheet.getRow(5).height = 16;
		sheet.getRow(6).height = 8; // spacer

		// --- Section title: Ringkasan Performa ---
		sheet.mergeCells("A7:G7");
		const sec1 = sheet.getCell("A7");
		sec1.value = "Ringkasan Performa Individu";
		sec1.font = { size: 12, bold: true, color: { argb: C.primary } };
		sheet.getRow(7).height = 22;

		// --- Table header (row 8) ---
		const headers = [
			"Nama",
			"NIK",
			"Departemen",
			"Hadir",
			"Telat",
			"Alpa",
			"Cuti/Izin",
		];
		for (let i = 0; i < headers.length; i++) {
			const cell = sheet.getCell(8, i + 1);
			cell.value = headers[i];
			cell.font = { size: 9, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = {
				vertical: "middle",
				horizontal: i < 3 ? "left" : "center",
				indent: i < 3 ? 1 : 0,
			};
			cell.border = {
				top: { style: "thin", color: { argb: C.primary } },
				left: { style: "thin", color: { argb: C.primary } },
				right: { style: "thin", color: { argb: C.primary } },
				bottom: { style: "thin", color: { argb: C.primary } },
			};
		}
		sheet.getRow(8).height = 22;

		// --- Data rows ---
		let row = 9;
		const summaryData = recaps.map((e) => ({
			name: e.name,
			employeeCode: e.employeeCode,
			department: e.department ?? "",
			totalPresent: e.totalPresent,
			totalLate: e.totalLate,
			totalAbsent: e.totalAbsent,
			totalLeave: e.totalLeave,
		}));
		for (const r of summaryData) {
			const totalDays = r.totalPresent + r.totalAbsent + r.totalLeave;
			const values = [
				r.name,
				r.employeeCode,
				r.department || "-",
				`${r.totalPresent}/${totalDays}`,
				`${r.totalLate}`,
				`${r.totalAbsent}`,
				`${r.totalLeave}`,
			];
			for (let i = 0; i < values.length; i++) {
				const cell = sheet.getCell(row, i + 1);
				cell.value = values[i];
				cell.font = { size: 9, bold: i === 0, color: { argb: C.dark } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: row % 2 === 0 ? C.lightBg : C.white },
				};
				cell.alignment = {
					vertical: "middle",
					horizontal: i < 3 ? "left" : "center",
					indent: i < 3 ? 1 : 0,
				};
				cell.border = {
					top: { style: "thin", color: { argb: C.border } },
					left: { style: "thin", color: { argb: C.border } },
					right: { style: "thin", color: { argb: C.border } },
					bottom: { style: "thin", color: { argb: C.border } },
				};
			}
			sheet.getRow(row).height = 18;
			row++;
		}

		// --- Spacer ---
		row += 1;

		// --- Section title: Rincian Perhitungan Potongan ---
		sheet.mergeCells(row, 1, row, 7);
		const sec2 = sheet.getCell(row, 1);
		sec2.value = "Rincian Perhitungan Potongan (Hari)";
		sec2.font = { size: 12, bold: true, color: { argb: C.primary } };
		sheet.getRow(row).height = 22;
		row++;

		// --- Formula notes ---
		const formulas = [
			"Akumulasi Jam = (Total Telat + Total Pulang Cepat) ÷ 420 menit — dibulatkan ke bawah",
			"Lupa Absen = Jumlah absen tidak lengkap ÷ 2 — dibulatkan ke bawah",
			"Alpa = Total hari tidak hadir tanpa keterangan",
			"Cuti/Izin = Total hari cuti/izin yang disetujui",
		];
		for (const f of formulas) {
			sheet.mergeCells(row, 1, row, 7);
			const cell = sheet.getCell(row, 1);
			cell.value = `  ${f}`;
			cell.font = { size: 8, italic: true, color: { argb: C.gray } };
			sheet.getRow(row).height = 14;
			row++;
		}
		row++;

		// --- Penalty table header ---
		// 7 columns: Nama | Menit (Telat+PC) | Akumulasi (÷420) | Lupa Absen (÷2) | Alpa | Cuti/Izin | Total Potongan
		const penaltyHeaders = [
			"Nama",
			"Menit Terlambat\n+ Pulang Cepat",
			"Akumulasi\n(÷ 420)",
			"Lupa Absen\n(÷ 2)",
			"Alpa",
			"Cuti/Izin",
			"Total\nPotongan",
		];
		for (let i = 0; i < penaltyHeaders.length; i++) {
			const cell = sheet.getCell(row, i + 1);
			cell.value = penaltyHeaders[i];
			cell.font = { size: 8, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = {
				vertical: "middle",
				horizontal: i === 0 ? "left" : "center",
				wrapText: true,
				indent: i === 0 ? 1 : 0,
			};
			cell.border = {
				top: { style: "thin", color: { argb: C.primary } },
				left: { style: "thin", color: { argb: C.primary } },
				right: { style: "thin", color: { argb: C.primary } },
				bottom: { style: "thin", color: { argb: C.primary } },
			};
		}
		sheet.getRow(row).height = 30;
		row++;

		// --- Penalty data rows ---
		const todayStr = timezoneDate(new Date());
		let grandMins = 0,
			grandPenaltyMins = 0,
			grandPunch = 0,
			grandAbsent = 0,
			grandLeave = 0,
			grandTotal = 0;
		for (const e of recaps) {
			const {
				totalLateMins,
				totalEarlyMins,
				totalMins,
				penaltyMins,
				missed,
				penaltyPunch,
				total,
			} = computePenalty(e, todayStr);
			grandMins += totalMins;
			grandPenaltyMins += penaltyMins;
			grandPunch += penaltyPunch;
			grandAbsent += e.totalAbsent;
			grandLeave += e.totalLeave;
			grandTotal += total;

			const values = [
				e.name,
				`${totalLateMins} + ${totalEarlyMins} = ${totalMins} mnt`,
				`${totalMins} ÷ 420 = ${penaltyMins}`,
				`${missed} ÷ 2 = ${penaltyPunch}`,
				`${e.totalAbsent}`,
				`${e.totalLeave}`,
				`${total}`,
			];
			for (let i = 0; i < values.length; i++) {
				const cell = sheet.getCell(row, i + 1);
				cell.value = values[i];
				cell.font = {
					size: 8,
					bold: i === 0 || i === 6,
					color: { argb: i === 6 ? C.red : C.dark },
				};
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: {
						argb: i === 6 ? C.lightBg : row % 2 === 0 ? C.lightBg : C.white,
					},
				};
				cell.alignment = {
					vertical: "middle",
					horizontal: i === 0 ? "left" : "center",
					indent: i === 0 ? 1 : 0,
				};
				cell.border = {
					top: { style: "thin", color: { argb: C.border } },
					left: { style: "thin", color: { argb: C.border } },
					right: { style: "thin", color: { argb: C.border } },
					bottom: { style: "thin", color: { argb: C.border } },
				};
			}
			sheet.getRow(row).height = 18;
			row++;
		}

		// --- Grand total row ---
		const grandValues = [
			"TOTAL KESELURUHAN",
			`${grandMins} mnt`,
			`${grandPenaltyMins}`,
			`${grandPunch}`,
			`${grandAbsent}`,
			`${grandLeave}`,
			`${grandTotal}`,
		];
		for (let i = 0; i < grandValues.length; i++) {
			const cell = sheet.getCell(row, i + 1);
			cell.value = grandValues[i];
			cell.font = { size: 9, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = {
				vertical: "middle",
				horizontal: i === 0 ? "left" : "center",
				indent: i === 0 ? 1 : 0,
			};
			cell.border = {
				top: { style: "thin", color: { argb: C.primary } },
				left: { style: "thin", color: { argb: C.primary } },
				right: { style: "thin", color: { argb: C.primary } },
				bottom: { style: "thin", color: { argb: C.primary } },
			};
		}
		sheet.getRow(row).height = 22;

		return workbook;
	}
	async generateDailyRecapExcel(month: number, year: number) {
		const recaps = await this.buildDailyRecap(month, year);
		const monthNames = [
			"Januari",
			"Februari",
			"Maret",
			"April",
			"Mei",
			"Juni",
			"Juli",
			"Agustus",
			"September",
			"Oktober",
			"November",
			"Desember",
		];
		const workbook = new Workbook();

		const C = {
			primary: "FF00647C",
			primaryDark: "FF004E61",
			dark: "FF111C2D",
			gray: "FF6E797E",
			lightBg: "FFF0F3FF",
			green: "FF006C49",
			amber: "FF894E00",
			red: "FFBA1A1A",
			white: "FFFFFFFF",
			border: "FFD2DADE",
		};
		const thin = (color: string) => ({
			top: { style: "thin" as const, color: { argb: color } },
			left: { style: "thin" as const, color: { argb: color } },
			right: { style: "thin" as const, color: { argb: color } },
			bottom: { style: "thin" as const, color: { argb: color } },
		});

		if (!recaps.length) {
			const emptySheet = workbook.addWorksheet("Rekap Kosong");
			emptySheet.getCell("A1").value =
				`Tidak ada data pegawai aktif untuk periode ${monthNames[month - 1]} ${year}.`;
			return workbook;
		}

		for (const employee of recaps) {
			const baseName =
				employee.name
					.replace(/[*?:/\\[\]]/g, "")
					.replace(/^'+|'+$/g, "")
					.trim()
					.slice(0, 20) || "Pegawai";
			const safeTitle = `${baseName} (${employee.id})`;
			const sheet = workbook.addWorksheet(safeTitle);
			// 6 columns: Tanggal, Hari, Masuk, Pulang, Status, Telat, Pulang Cepat -> 7
			sheet.columns = [
				{ width: 14 }, // Tanggal
				{ width: 34 }, // Nama (header banner)
				{ width: 12 }, // Masuk
				{ width: 12 }, // Pulang
				{ width: 14 }, // Status
				{ width: 12 }, // Telat
				{ width: 16 }, // Pulang Cepat
			];

			// --- Header banner ---
			sheet.mergeCells("A1:G1");
			const title = sheet.getCell("A1");
			title.value = `REKAP HARIAN PEGAWAI`;
			title.font = { size: 16, bold: true, color: { argb: C.white } };
			title.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			title.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
			sheet.getRow(1).height = 30;

			sheet.mergeCells("A2:G2");
			const sub = sheet.getCell("A2");
			sub.value = `${employee.name} — ${employee.employeeCode} — ${employee.shiftName || "-"} — Periode ${monthNames[month - 1]} ${year}`;
			sub.font = { size: 10, bold: true, color: { argb: C.white } };
			sub.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primaryDark },
			};
			sub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
			sheet.getRow(2).height = 20;

			sheet.getRow(3).height = 8;

			// --- Stat cards row 4-5 ---
			const {
				totalMins,
				penaltyMins,
				missed,
				penaltyPunch,
				total: grandTotal,
			} = computePenalty(employee, timezoneDate(new Date()));

			const cards = [
				{
					range: "A4:B4",
					v: `${employee.totalPresent}`,
					l: "HADIR",
					c: C.green,
				},
				{ range: "C4:D4", v: `${employee.totalLate}`, l: "TELAT", c: C.amber },
				{ range: "E4:F4", v: `${employee.totalAbsent}`, l: "ALPA", c: C.red },
				{
					range: "G4:G4",
					v: `${employee.totalLeave}`,
					l: "CUTI/IZIN",
					c: C.primary,
				},
			] as const;
			for (const card of cards) {
				const start = card.range.split(":")[0]!;
				sheet.mergeCells(card.range);
				const cell = sheet.getCell(start);
				cell.value = card.v;
				cell.font = { size: 13, bold: true, color: { argb: C.dark } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: C.lightBg },
				};
				cell.border = {
					top: { style: "thick", color: { argb: card.c } },
					left: { style: "thin", color: { argb: C.border } },
					right: { style: "thin", color: { argb: C.border } },
					bottom: { style: "thin", color: { argb: C.border } },
				};
				cell.alignment = { vertical: "middle", horizontal: "center" };
			}
			sheet.getRow(4).height = 26;
			const labels = ["A5:B5", "C5:D5", "E5:F5", "G5:G5"] as const;
			const labelVals = cards.map((c) => c.l);
			for (let i = 0; i < labels.length; i++) {
				const r = labels[i]!;
				const start = r.split(":")[0]!;
				sheet.mergeCells(r);
				const cell = sheet.getCell(start);
				cell.value = labelVals[i];
				cell.font = { size: 8, bold: true, color: { argb: C.gray } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: C.lightBg },
				};
				cell.border = {
					left: { style: "thin", color: { argb: C.border } },
					right: { style: "thin", color: { argb: C.border } },
					bottom: { style: "thin", color: { argb: C.border } },
				};
				cell.alignment = { vertical: "middle", horizontal: "center" };
			}
			sheet.getRow(5).height = 15;
			sheet.getRow(6).height = 8;

			// --- Table header row 7 ---
			const headers = [
				"Tanggal",
				"Hari",
				"Masuk",
				"Pulang",
				"Status",
				"Telat (mnt)",
				"Pulang Cepat (mnt)",
			];
			for (let i = 0; i < headers.length; i++) {
				const cell = sheet.getCell(7, i + 1);
				cell.value = headers[i];
				cell.font = { size: 9, bold: true, color: { argb: C.white } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: C.primary },
				};
				cell.alignment = {
					vertical: "middle",
					horizontal: i === 1 ? "left" : "center",
					indent: i === 1 ? 1 : 0,
				};
				cell.border = thin(C.primary);
			}
			sheet.getRow(7).height = 22;

			// --- Daily data rows ---
			let row = 8;
			for (const day of employee.days) {
				const statusLabel = day.isHoliday
					? "Libur"
					: !day.isWorkDay
						? "Off"
						: day.status === "PRESENT"
							? "Hadir"
							: day.status === "LATE"
								? "Telat"
								: day.status === "EARLY_OUT"
									? "Pulang Cepat"
									: day.status === "ABSENT"
										? "Alpa"
										: day.status === "LEAVE"
											? "Cuti/Izin"
											: day.status === "IN_PROGRESS"
												? "Berjalan"
												: day.status;
				const dayNames = [
					"Minggu",
					"Senin",
					"Selasa",
					"Rabu",
					"Kamis",
					"Jumat",
					"Sabtu",
				];
				const values = [
					day.date,
					dayNames[weekdayFromDateStr(day.date)],
					day.clockIn ?? "-",
					day.clockOut ?? "-",
					statusLabel,
					day.lateMinutes > 0 ? `${day.lateMinutes}` : "-",
					day.earlyOutMinutes > 0 ? `${day.earlyOutMinutes}` : "-",
				];
				for (let i = 0; i < values.length; i++) {
					const cell = sheet.getCell(row, i + 1);
					cell.value = values[i];
					cell.font = { size: 9, color: { argb: C.dark } };
					cell.fill = {
						type: "pattern",
						pattern: "solid",
						fgColor: { argb: row % 2 === 0 ? C.white : C.lightBg },
					};
					cell.alignment = {
						vertical: "middle",
						horizontal: i === 1 ? "left" : "center",
						indent: i === 1 ? 1 : 0,
					};
					cell.border = thin(C.border);
				}
				// Color-code status cell
				const statusCell = sheet.getCell(row, 5);
				const statusColor = day.isHoliday
					? C.amber
					: !day.isWorkDay
						? C.gray
						: day.status === "ABSENT"
							? C.red
							: day.status === "LATE" || day.status === "EARLY_OUT"
								? C.amber
								: day.status === "LEAVE"
									? C.primary
									: day.status === "PRESENT"
										? C.green
										: C.gray;
				statusCell.font = { size: 9, bold: true, color: { argb: statusColor } };
				sheet.getRow(row).height = 16;
				row++;
			}

			// --- Spacer ---
			row += 1;

			// --- Penalty summary header ---
			sheet.mergeCells(row, 1, row, 7);
			const sec = sheet.getCell(row, 1);
			sec.value = "Rincian Perhitungan Potongan (Hari)";
			sec.font = { size: 12, bold: true, color: { argb: C.primary } };
			sheet.getRow(row).height = 22;
			row++;

			const formulas = [
				"Akumulasi Jam = (Total Telat + Total Pulang Cepat) ÷ 420 menit — dibulatkan ke bawah",
				"Lupa Absen = Jumlah absen tidak lengkap ÷ 2 — dibulatkan ke bawah",
				"Alpa = Total hari tidak hadir tanpa keterangan",
				"Cuti/Izin = Total hari cuti/izin yang disetujui",
			];
			for (const f of formulas) {
				sheet.mergeCells(row, 1, row, 7);
				const cell = sheet.getCell(row, 1);
				cell.value = `  ${f}`;
				cell.font = { size: 8, italic: true, color: { argb: C.gray } };
				sheet.getRow(row).height = 14;
				row++;
			}
			row++;

			const penaltyHeaders = [
				"Komponen",
				"Perhitungan",
				"Hasil",
				"",
				"",
				"",
				"",
			];
			for (let i = 0; i < 7; i++) {
				const cell = sheet.getCell(row, i + 1);
				cell.value = i < 3 ? penaltyHeaders[i] : "";
				cell.font = { size: 9, bold: true, color: { argb: C.white } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: C.primary },
				};
				cell.alignment = {
					vertical: "middle",
					horizontal: i === 0 ? "left" : "center",
					indent: i === 0 ? 1 : 0,
				};
				cell.border = thin(C.primary);
			}
			sheet.getRow(row).height = 20;
			row++;

			const penaltyRows = [
				{
					label: "Akumulasi Jam (÷ 420)",
					calc: `${totalMins} ÷ 420`,
					result: `${penaltyMins}`,
				},
				{
					label: "Lupa Absen (÷ 2)",
					calc: `${missed} ÷ 2`,
					result: `${penaltyPunch}`,
				},
				{
					label: "Alpa (Tidak Hadir)",
					calc: "-",
					result: `${employee.totalAbsent}`,
				},
				{ label: "Cuti / Izin", calc: "-", result: `${employee.totalLeave}` },
			];
			for (const p of penaltyRows) {
				const values = [p.label, p.calc, p.result, "", "", "", ""];
				for (let i = 0; i < 7; i++) {
					const cell = sheet.getCell(row, i + 1);
					cell.value = values[i];
					cell.font = { size: 9, bold: i === 0, color: { argb: C.dark } };
					cell.fill = {
						type: "pattern",
						pattern: "solid",
						fgColor: { argb: row % 2 === 0 ? C.white : C.lightBg },
					};
					cell.alignment = {
						vertical: "middle",
						horizontal: i === 0 ? "left" : "center",
						indent: i === 0 ? 1 : 0,
					};
					cell.border = thin(C.border);
				}
				sheet.getRow(row).height = 18;
				row++;
			}

			// Total row
			const totalValues = [
				"TOTAL POTONGAN",
				"",
				`${grandTotal} Hari`,
				"",
				"",
				"",
				"",
			];
			for (let i = 0; i < 7; i++) {
				const cell = sheet.getCell(row, i + 1);
				cell.value = totalValues[i];
				cell.font = { size: 9, bold: true, color: { argb: C.white } };
				cell.fill = {
					type: "pattern",
					pattern: "solid",
					fgColor: { argb: C.primary },
				};
				cell.alignment = {
					vertical: "middle",
					horizontal: i === 0 ? "left" : "center",
					indent: i === 0 ? 1 : 0,
				};
				cell.border = thin(C.primary);
			}
			sheet.getRow(row).height = 22;
		}
		return workbook;
	}
}

export class JaspelService {
	constructor(private db: Db) {}
	async getVariables(filter: ListFilter = {}) {
		const pagination = normalizePageParams(filter);
		const where = and(
			eq(schema.employees.isActive, true),
			filter.search
				? or(
						ilike(schema.employees.name, `%${filter.search}%`),
						ilike(schema.employees.employeeCode, `%${filter.search}%`),
					)
				: undefined,
		);
		const employees = await this.db
			.select({
				id: schema.employees.id,
				name: schema.employees.name,
				employeeCode: schema.employees.employeeCode,
				position: schema.employees.position,
				golongan: schema.employees.golongan,
				pendidikan: schema.employees.pendidikan,
				joinDate: schema.employees.joinDate,
			})
			.from(schema.employees)
			.where(where)
			.orderBy(asc(schema.employees.name))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const values = employees.length
			? await this.db
					.select()
					.from(schema.employeeJaspelVariables)
					.where(
						inArray(
							schema.employeeJaspelVariables.employeeId,
							employees.map((employee) => employee.id),
						),
					)
			: [];
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.employees)
			.where(where);
		return {
			data: employees.map((employee) => {
				const v = values.find((val) => val.employeeId === employee.id);
				return {
					employeeId: employee.id,
					name: employee.name,
					employeeCode: employee.employeeCode,
					position: employee.position,
					golongan: employee.golongan,
					pendidikan: employee.pendidikan,
					joinDate: employee.joinDate,
					jenisKetenagaanPoin: v?.jenisKetenagaanPoin ?? 0,
					masaKerja: v?.masaKerja ?? 0,
					masaKerjaPoin: v?.masaKerjaPoin ?? 0,
					rangkapTugas: v?.rangkapTugas ?? 0,
					tanggungJawabKlaster: v?.tanggungJawabKlaster ?? 0,
				};
			}),
			meta: createPageMeta(total, pagination),
		};
	}
	async updateVariable(
		employeeId: number,
		data: {
			jenisKetenagaanPoin: number;
			masaKerja: number;
			masaKerjaPoin: number;
			rangkapTugas: number;
			tanggungJawabKlaster: number;
		},
	) {
		await this.db
			.insert(schema.employeeJaspelVariables)
			.values({ employeeId, ...data })
			.onConflictDoUpdate({
				target: schema.employeeJaspelVariables.employeeId,
				set: { ...data, updatedAt: new Date() },
			});
		return { success: true };
	}
	async getDistributions(
		month: number,
		year: number,
		filter: ListFilter & { all?: boolean } = {},
	) {
		const pagination = filter.all ? undefined : normalizePageParams(filter);
		const where = and(
			eq(schema.jaspelDistributions.month, month),
			eq(schema.jaspelDistributions.year, year),
			filter.search
				? or(
						ilike(schema.employees.name, `%${filter.search}%`),
						ilike(schema.employees.employeeCode, `%${filter.search}%`),
					)
				: undefined,
		);
		const [fund] = await this.db
			.select()
			.from(schema.jaspelFunds)
			.where(
				and(
					eq(schema.jaspelFunds.month, month),
					eq(schema.jaspelFunds.year, year),
				),
			)
			.limit(1);
		const distQuery = this.db
			.select({
				id: schema.jaspelDistributions.id,
				employeeId: schema.jaspelDistributions.employeeId,
				name: schema.employees.name,
				employeeCode: schema.employees.employeeCode,
				position: schema.employees.position,
				golongan: schema.employees.golongan,
				pendidikan: schema.employees.pendidikan,
				jenisKetenagaanPoin: schema.jaspelDistributions.jenisKetenagaanPoin,
				masaKerja: schema.jaspelDistributions.masaKerja,
				masaKerjaPoin: schema.jaspelDistributions.masaKerjaPoin,
				rangkapTugas: schema.jaspelDistributions.rangkapTugas,
				tanggungJawabKlaster: schema.jaspelDistributions.tanggungJawabKlaster,
				hariMasukKerja: schema.jaspelDistributions.hariMasukKerja,
				hariKerja: schema.jaspelDistributions.hariKerja,
				poinVariabelKetenagaan:
					schema.jaspelDistributions.poinVariabelKetenagaan,
				persentaseKehadiran: schema.jaspelDistributions.persentaseKehadiran,
				jumlahTotalPoin: schema.jaspelDistributions.jumlahTotalPoin,
				pagu: schema.jaspelDistributions.pagu,
				finalAmount: schema.jaspelDistributions.finalAmount,
			})
			.from(schema.jaspelDistributions)
			.innerJoin(
				schema.employees,
				eq(schema.employees.id, schema.jaspelDistributions.employeeId),
			)
			.where(where)
			.orderBy(asc(schema.employees.name));
		const distributions = pagination
			? await distQuery.limit(pagination.limit).offset(pagination.offset)
			: await distQuery;
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.jaspelDistributions)
			.innerJoin(
				schema.employees,
				eq(schema.employees.id, schema.jaspelDistributions.employeeId),
			)
			.where(where);
		return {
			fund: fund ?? null,
			distributions,
			meta: createPageMeta(
				total,
				pagination ?? { page: 1, limit: Math.max(total, 1), offset: 0 },
			),
		};
	}
	async calculate(
		month: number,
		year: number,
		totalFund: number,
		extra?: {
			pendapatan?: number;
			operasional?: number;
			namaPuskesmas?: string;
		},
	) {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${year}, ${month})`);
			const [existing] = await tx
				.select()
				.from(schema.jaspelFunds)
				.where(
					and(
						eq(schema.jaspelFunds.month, month),
						eq(schema.jaspelFunds.year, year),
					),
				)
				.limit(1);
			if (existing && existing.status !== "DRAFT")
				throw new ApiError(409, "Jaspel period is locked");
			const reports = new ReportsService(tx);
			const ruleSnapshot = {
				formula: "Ketenagaan-Puskesmas",
				formulaVersion: "KETENAGAAN-2026.1",
			};
			const recaps = await reports.buildDailyRecapForCalculation(month, year),
				variables = await tx.select().from(schema.employeeJaspelVariables),
				rows: (typeof schema.jaspelDistributions.$inferInsert)[] = [];
			let totalPoints = 0;
			for (const employee of recaps) {
				const variable = variables.find(
					(v) => v.employeeId === employee.id,
				) ?? {
					jenisKetenagaanPoin: 0,
					masaKerja: 0,
					masaKerjaPoin: 0,
					rangkapTugas: 0,
					tanggungJawabKlaster: 0,
				};
				// Col 4: Hari Masuk Kerja (dari absensi)
				const hariMasukKerja = employee.totalPresent;
				// Col 5: Hari Kerja (total hari kerja bulan itu)
				const hariKerja = employee.days.filter((d) => d.isWorkDay).length;
				// Col 8 = 1 + 3 + 6 + 7
				const poinVariabelKetenagaan =
					variable.jenisKetenagaanPoin +
					variable.masaKerjaPoin +
					variable.rangkapTugas +
					variable.tanggungJawabKlaster;
				// Col 9 = Col4 / Col5 (persentase)
				const persentaseKehadiran =
					hariKerja > 0 ? hariMasukKerja / hariKerja : 0;
				// Col 10 = Col8 × Col4 / Col5
				const jumlahTotalPoin = poinVariabelKetenagaan * persentaseKehadiran;
				totalPoints += jumlahTotalPoin;
				rows.push({
					month,
					year,
					employeeId: employee.id,
					jenisKetenagaanPoin: variable.jenisKetenagaanPoin,
					masaKerja: variable.masaKerja,
					masaKerjaPoin: variable.masaKerjaPoin,
					rangkapTugas: variable.rangkapTugas,
					tanggungJawabKlaster: variable.tanggungJawabKlaster,
					hariMasukKerja,
					hariKerja,
					poinVariabelKetenagaan,
					persentaseKehadiran,
					jumlahTotalPoin,
					pagu: totalFund,
					finalAmount: 0,
				});
			}
			if (totalFund > 0 && totalPoints <= 0)
				throw new ApiError(409, "No eligible Jaspel points");
			let allocated = 0;
			for (const row of rows) {
				row.finalAmount = totalPoints
					? Math.floor((row.jumlahTotalPoin / totalPoints) * totalFund)
					: 0;
				allocated += row.finalAmount;
			}
			const remainder = totalFund - allocated;
			const eligible = rows
				.filter((r) => r.jumlahTotalPoin > 0)
				.map((r) => ({
					row: r,
					rem: totalPoints
						? ((r.jumlahTotalPoin / totalPoints) * totalFund) % 1
						: 0,
				}))
				.sort((a, b) => b.rem - a.rem);
			for (let i = 0; i < remainder && i < eligible.length; i++) {
				const item = eligible[i];
				if (item) {
					item.row.finalAmount += 1;
				}
			}
			await tx
				.delete(schema.jaspelDistributions)
				.where(
					and(
						eq(schema.jaspelDistributions.month, month),
						eq(schema.jaspelDistributions.year, year),
					),
				);
			if (!existing) {
				await tx.insert(schema.jaspelFunds).values({
					month,
					year,
					totalFund,
					pendapatan: extra?.pendapatan ?? 0,
					operasional: extra?.operasional ?? 0,
					namaPuskesmas: extra?.namaPuskesmas ?? "",
					status: "DRAFT",
					formulaVersion: ruleSnapshot.formulaVersion,
					ruleSnapshot,
				});
			} else {
				const [updated] = await tx
					.update(schema.jaspelFunds)
					.set({
						totalFund,
						pendapatan: extra?.pendapatan ?? existing.pendapatan,
						operasional: extra?.operasional ?? existing.operasional,
						namaPuskesmas: extra?.namaPuskesmas ?? existing.namaPuskesmas,
						formulaVersion: ruleSnapshot.formulaVersion,
						ruleSnapshot,
						updatedAt: new Date(),
					})
					.where(
						and(
							eq(schema.jaspelFunds.id, existing.id),
							eq(schema.jaspelFunds.status, "DRAFT"),
						),
					)
					.returning();
				if (!updated) throw new ApiError(409, "Jaspel period is locked");
			}
			if (rows.length) await tx.insert(schema.jaspelDistributions).values(rows);
			return {
				success: true,
				status: "DRAFT",
				formulaVersion: ruleSnapshot.formulaVersion,
			};
		});
	}
	async transition(
		month: number,
		year: number,
		userId: number,
		status: "REVIEWED" | "FINAL" | "LOCKED",
	) {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${year}, ${month})`);
			const [fund] = await tx
				.select()
				.from(schema.jaspelFunds)
				.where(
					and(
						eq(schema.jaspelFunds.month, month),
						eq(schema.jaspelFunds.year, year),
					),
				)
				.limit(1);
			if (!fund) throw new ApiError(404, "Jaspel period not found");
			const allowed: Record<string, string> = {
				DRAFT: "REVIEWED",
				REVIEWED: "FINAL",
				FINAL: "LOCKED",
			};
			if (allowed[fund.status] !== status)
				throw new ApiError(
					409,
					`Illegal Jaspel transition: ${fund.status} -> ${status}`,
				);
			const [result] = await tx
				.update(schema.jaspelFunds)
				.set({
					status,
					reviewedBy: status === "REVIEWED" ? userId : fund.reviewedBy,
					finalizedBy: status === "FINAL" ? userId : fund.finalizedBy,
					lockedAt: status === "LOCKED" ? new Date() : fund.lockedAt,
					updatedAt: new Date(),
				})
				.where(
					and(
						eq(schema.jaspelFunds.id, fund.id),
						eq(schema.jaspelFunds.status, fund.status),
					),
				)
				.returning();
			if (!result)
				throw new ApiError(409, "Jaspel period changed concurrently");
			return result;
		});
	}

	async unlock(month: number, year: number) {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${year}, ${month})`);
			const [fund] = await tx
				.select()
				.from(schema.jaspelFunds)
				.where(
					and(
						eq(schema.jaspelFunds.month, month),
						eq(schema.jaspelFunds.year, year),
					),
				)
				.limit(1);
			if (!fund) throw new ApiError(404, "Jaspel period not found");
			if (fund.status === "DRAFT")
				throw new ApiError(409, "Jaspel period is not locked");
			const [result] = await tx
				.update(schema.jaspelFunds)
				.set({
					status: "DRAFT",
					lockedAt: null,
					updatedAt: new Date(),
				})
				.where(
					and(
						eq(schema.jaspelFunds.id, fund.id),
						eq(schema.jaspelFunds.status, fund.status),
					),
				)
				.returning();
			if (!result)
				throw new ApiError(409, "Jaspel period changed concurrently");
			return result;
		});
	}

	async remove(month: number, year: number) {
		return this.db.transaction(async (tx) => {
			await tx.execute(sql`SELECT pg_advisory_xact_lock(${year}, ${month})`);
			const deleted = await tx
				.delete(schema.jaspelFunds)
				.where(
					and(
						eq(schema.jaspelFunds.month, month),
						eq(schema.jaspelFunds.year, year),
					),
				)
				.returning();
			if (!deleted.length) throw new ApiError(404, "Jaspel period not found");
			await tx
				.delete(schema.jaspelDistributions)
				.where(
					and(
						eq(schema.jaspelDistributions.month, month),
						eq(schema.jaspelDistributions.year, year),
					),
				);
			return { success: true };
		});
	}
	async getHistory() {
		return this.db
			.select({
				month: schema.jaspelFunds.month,
				year: schema.jaspelFunds.year,
				totalFund: schema.jaspelFunds.totalFund,
				pendapatan: schema.jaspelFunds.pendapatan,
				operasional: schema.jaspelFunds.operasional,
				namaPuskesmas: schema.jaspelFunds.namaPuskesmas,
				status: schema.jaspelFunds.status,
				formulaVersion: schema.jaspelFunds.formulaVersion,
				createdAt: schema.jaspelFunds.createdAt,
				updatedAt: schema.jaspelFunds.updatedAt,
			})
			.from(schema.jaspelFunds)
			.orderBy(desc(schema.jaspelFunds.year), desc(schema.jaspelFunds.month));
	}
	async generateExcel(month: number, year: number) {
		const data = await this.getDistributions(month, year, { all: true });
		const fund = data.fund;
		const workbook = new Workbook();
		const sheet = workbook.addWorksheet("Jaspel", {
			views: [{ showGridLines: false }],
		});
		const C = {
			primary: "FF00647C",
			dark: "FF111C2D",
			gray: "FF6E797E",
			white: "FFFFFFFF",
			lightBg: "FFF0F3FF",
			border: "FFD2DADE",
		};
		const thin = (color: string) => ({
			top: { style: "thin" as const, color: { argb: color } },
			left: { style: "thin" as const, color: { argb: color } },
			bottom: { style: "thin" as const, color: { argb: color } },
			right: { style: "thin" as const, color: { argb: color } },
		});
		const bulanNama = new Date(year, month - 1).toLocaleDateString("id-ID", {
			month: "long",
			year: "numeric",
		});
		const fmtRp = (n: number) => new Intl.NumberFormat("id-ID").format(n || 0);

		// 17 columns: A..Q
		const widths = [
			5, 26, 20, 7, 9, 10, 9, 10, 10, 10, 13, 12, 12, 12, 14, 14, 14,
		];
		for (let i = 0; i < widths.length; i++)
			sheet.getColumn(i + 1).width = widths[i];

		// --- Header ---
		sheet.mergeCells("A1:Q1");
		sheet.getCell("A1").value = "DAFTAR PENGHITUNGAN JASA PELAYANAN MEDIS";
		sheet.getCell("A1").font = {
			size: 14,
			bold: true,
			color: { argb: C.dark },
		};
		sheet.getCell("A1").alignment = { horizontal: "center" };
		sheet.getRow(1).height = 24;

		sheet.mergeCells("A2:Q2");
		sheet.getCell("A2").value = `BULAN ${bulanNama.toUpperCase()}`;
		sheet.getCell("A2").font = {
			size: 12,
			bold: true,
			color: { argb: C.primary },
		};
		sheet.getCell("A2").alignment = { horizontal: "center" };
		sheet.getRow(2).height = 20;

		sheet.mergeCells("A3:G3");
		sheet.getCell("A3").value =
			`NAMA PUSKESMAS : ${fund?.namaPuskesmas || "PUSKESMAS"}`;
		sheet.getCell("A3").font = {
			size: 10,
			bold: true,
			color: { argb: C.dark },
		};
		sheet.getCell("A3").alignment = { horizontal: "left" };

		sheet.mergeCells("A4:G4");
		sheet.getCell("A4").value =
			`JML. PENDAPATAN KAPITASI + F : ${fmtRp(fund?.pendapatan ?? 0)}`;
		sheet.getCell("A4").font = { size: 10, color: { argb: C.dark } };
		sheet.mergeCells("H4:Q4");
		sheet.getCell("H4").value =
			`JUMLAH JASPEL : ${fmtRp(fund?.totalFund ?? 0)}`;
		sheet.getCell("H4").font = { size: 10, color: { argb: C.dark } };
		sheet.mergeCells("A5:G5");
		sheet.getCell("A5").value =
			`JUMLAH OPERASIONAL : ${fmtRp(fund?.operasional ?? 0)}`;
		sheet.getCell("A5").font = { size: 10, color: { argb: C.dark } };

		// --- Table header ---
		const headerRow = 7;
		// Row 7: group headers. Col 1-5 individual, 6-8 POIN KETENAGAAN, 9-10 KEHADIRAN, 11-17 individual
		const groupHeaders: Array<{ start: number; end: number; label: string }> = [
			{ start: 1, end: 1, label: "NO" },
			{ start: 2, end: 2, label: "NAMA" },
			{ start: 3, end: 3, label: "JABATAN" },
			{ start: 4, end: 4, label: "GOL" },
			{ start: 5, end: 5, label: "PENDIDIKAN" },
			{ start: 6, end: 8, label: "POIN KETENAGAAN" },
			{ start: 9, end: 10, label: "KEHADIRAN" },
			{ start: 11, end: 11, label: "RANGKAP TUGAS ADMINISTRASI" },
			{ start: 12, end: 12, label: "TANGGUNG JAWAB KLASTER" },
			{ start: 13, end: 13, label: "POIN VARIABEL KETENAGAAN" },
			{ start: 14, end: 14, label: "PERSENTASE KEHADIRAN" },
			{ start: 15, end: 15, label: "JUMLAH TOTAL SELURUH POINT" },
			{ start: 16, end: 16, label: "Jumlah nilai pagu" },
			{ start: 17, end: 17, label: "Jumlah Jasa Pelayanan" },
		];
		for (const g of groupHeaders) {
			if (g.end > g.start)
				sheet.mergeCells(headerRow, g.start, headerRow, g.end);
			const cell = sheet.getCell(headerRow, g.start);
			cell.value = g.label;
			cell.font = { size: 8, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = {
				vertical: "middle",
				horizontal: "center",
				wrapText: true,
			};
			cell.border = thin(C.border);
		}

		// Row 8: sub-headers
		const subHeaders = [
			"",
			"",
			"",
			"",
			"",
			"1 JENIS KETENAGAAN",
			"2 MASA KERJA (DLM THN)",
			"3 POIN MASA KERJA",
			"4 JUMLAH HARI MASUK KERJA",
			"5 JUMLAH HARI KERJA",
			"6",
			"7",
			"8 = 1+3+6+7",
			"9 = 4/5 x 100",
			"10 = 8 x 9",
			"11",
			"12",
		];
		for (let i = 0; i < subHeaders.length; i++) {
			const cell = sheet.getCell(headerRow + 1, i + 1);
			cell.value = subHeaders[i];
			cell.font = { size: 8, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = {
				vertical: "middle",
				horizontal: "center",
				wrapText: true,
			};
			cell.border = thin(C.border);
		}
		// Fill style for merged group cells (all cells in the merge range)
		for (const g of groupHeaders)
			if (g.end > g.start)
				for (let c = g.start; c <= g.end; c++) {
					const cell = sheet.getCell(headerRow, c);
					cell.fill = {
						type: "pattern",
						pattern: "solid",
						fgColor: { argb: C.primary },
					};
					cell.border = thin(C.border);
				}
		sheet.getRow(headerRow).height = 28;
		sheet.getRow(headerRow + 1).height = 28;

		// --- Data rows ---
		let row = headerRow + 2;
		const dist = data.distributions;
		let sumJenis = 0,
			sumMasaPoin = 0,
			sumPoinVar = 0,
			sumTotal = 0,
			sumFinal = 0;
		let i = 0;
		for (const d of dist) {
			const values: (string | number)[] = [
				i + 1,
				d.name,
				d.position || "-",
				d.golongan || "-",
				d.pendidikan || "-",
				d.jenisKetenagaanPoin,
				d.masaKerja,
				d.masaKerjaPoin,
				d.hariMasukKerja,
				d.hariKerja,
				d.rangkapTugas || "-",
				d.tanggungJawabKlaster || "-",
				Number(d.poinVariabelKetenagaan.toFixed(2)),
				Number((d.persentaseKehadiran * 100).toFixed(2)),
				Number(d.jumlahTotalPoin.toFixed(2)),
				d.pagu,
				d.finalAmount,
			];
			sumJenis += d.jenisKetenagaanPoin;
			sumMasaPoin += d.masaKerjaPoin;
			sumPoinVar += d.poinVariabelKetenagaan;
			sumTotal += d.jumlahTotalPoin;
			sumFinal += d.finalAmount;
			for (let col = 0; col < values.length; col++) {
				const cell = sheet.getCell(row, col + 1);
				cell.value = values[col];
				cell.font = { size: 9, color: { argb: C.dark } };
				cell.alignment = {
					vertical: "middle",
					horizontal: col === 1 || col === 2 ? "left" : "center",
				};
				cell.border = thin(C.border);
				if (row % 2 === 0) {
					cell.fill = {
						type: "pattern",
						pattern: "solid",
						fgColor: { argb: C.lightBg },
					};
				}
			}
			sheet.getRow(row).height = 16;
			row++;
			i++;
		}

		// --- Summary row ---
		const sumCell = (c: number, v: number, fmt = "0.00") => {
			const cell = sheet.getCell(row, c);
			cell.value = Number(v.toFixed(2));
			cell.numFmt = fmt;
			cell.font = { size: 9, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = { vertical: "middle", horizontal: "center" };
			cell.border = thin(C.border);
		};
		sheet.mergeCells(row, 1, row, 5);
		{
			const cell = sheet.getCell(row, 1);
			cell.value = "JUMLAH";
			cell.font = { size: 9, bold: true, color: { argb: C.white } };
			cell.fill = {
				type: "pattern",
				pattern: "solid",
				fgColor: { argb: C.primary },
			};
			cell.alignment = { vertical: "middle", horizontal: "right" };
			cell.border = thin(C.border);
		}
		sumCell(6, sumJenis);
		sumCell(8, sumMasaPoin);
		sumCell(13, sumPoinVar);
		sumCell(15, sumTotal);
		sumCell(16, fund?.totalFund ?? 0, "#,##0");
		sumCell(17, sumFinal, "#,##0");
		sheet.getRow(row).height = 20;
		return workbook;
	}
}

export class ShiftEngineService {
	constructor(private db: Db) {}
	async evaluateAttendance(input: {
		employeeId?: number;
		shiftIds?: number[] | null;
		timestamp: Date;
		type: "IN" | "OUT";
	}) {
		const date = timezoneDate(input.timestamp);
		const weekday = weekdayFromDateStr(date);
		if (
			(
				await this.db
					.select({ id: schema.holidays.id })
					.from(schema.holidays)
					.where(eq(schema.holidays.date, date))
			).length
		)
			return "PRESENT" as const;
		const datedAssignments = input.employeeId
			? await this.db
					.select({ shiftId: schema.employeeShiftAssignments.shiftId })
					.from(schema.employeeShiftAssignments)
					.where(
						and(
							eq(schema.employeeShiftAssignments.employeeId, input.employeeId),
							lte(schema.employeeShiftAssignments.startDate, date),
							or(
								isNull(schema.employeeShiftAssignments.endDate),
								gte(schema.employeeShiftAssignments.endDate, date),
							),
						),
					)
			: [];
		const shiftIds = datedAssignments.length
			? datedAssignments.map((assignment) => assignment.shiftId)
			: input.shiftIds;
		const shifts = shiftIds?.length
			? await this.db
					.select()
					.from(schema.shifts)
					.where(
						and(
							inArray(schema.shifts.id, shiftIds),
							eq(schema.shifts.isActive, true),
						),
					)
			: await this.db
					.select()
					.from(schema.shifts)
					.where(eq(schema.shifts.isActive, true));
		const candidates = shifts
			.filter(
				(s) =>
					s.workDays.includes(weekday) &&
					(!s.effectiveFrom || date >= s.effectiveFrom) &&
					(!s.effectiveTo || date <= s.effectiveTo),
			)
			.sort(
				(a, b) =>
					(b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? "") ||
					a.id - b.id,
			);
		const shift =
			selectBestShiftForDay(
				[{ id: 0, timestamp: input.timestamp, type: input.type }],
				candidates,
			).shift ?? candidates[0];
		if (!shift) return "PRESENT" as const;
		const scan = scanMinutes(input.timestamp);
		if (input.type === "IN") {
			if (shift.minInTime && scan < parseTime(shift.minInTime))
				return "ABSENT" as const;
			if (shift.maxLateTime && scan > parseTime(shift.maxLateTime))
				return "ABSENT" as const;
			return scan > parseTime(shift.startTime) + shift.toleranceMinutes
				? ("LATE" as const)
				: ("PRESENT" as const);
		}
		const minOut = shift.minOutTime ? parseTime(shift.minOutTime) : undefined;
		const maxOut = shift.maxOutTime ? parseTime(shift.maxOutTime) : undefined;
		const end = parseTime(shift.endTime);
		if (minOut !== undefined && scan < minOut) return "ABSENT" as const;
		if (maxOut !== undefined && scan > maxOut) return "ABSENT" as const;
		return scan < end - shift.earlyOutTolerance
			? ("EARLY_OUT" as const)
			: ("PRESENT" as const);
	}
}

export class AdmsService {
	constructor(
		private db: Db,
		private queue: Queue,
		private shifts: ShiftEngineService,
		private logger: Logger = console,
	) {}
	async findDevice(sn: string) {
		const [device] = await this.db
			.select()
			.from(schema.devices)
			.where(eq(schema.devices.serialNumber, sn));
		return device;
	}
	async findClaimedDevice(ip: string) {
		if (!ip) return;
		const [claim] = await this.db
			.select({ device: schema.devices })
			.from(schema.admsDeviceClaims)
			.innerJoin(
				schema.devices,
				eq(schema.admsDeviceClaims.deviceId, schema.devices.id),
			)
			.where(
				and(
					eq(schema.admsDeviceClaims.sourceIp, ip),
					eq(schema.admsDeviceClaims.status, "APPROVED"),
				),
			);
		return claim?.device;
	}
	async registerDevice(sn: string, ip: string) {
		const safeIp = ip || "0.0.0.0";
		const serialNumber =
			sn === "unknown" ? `NO-SN-${safeIp.replace(/[^a-zA-Z0-9]/g, "-")}` : sn;
		return this.db.transaction(async (tx) => {
			const [existing] = await tx
				.select()
				.from(schema.devices)
				.where(eq(schema.devices.serialNumber, serialNumber))
				.limit(1);
			const now = new Date();
			if (existing) {
				await tx
					.update(schema.devices)
					.set({ isOnline: true, lastSeen: now, ipAddress: ip, updatedAt: now })
					.where(eq(schema.devices.id, existing.id));
				return {
					...existing,
					isOnline: true,
					lastSeen: now,
					ipAddress: ip,
					updatedAt: now,
				};
			}
			const [device] = await tx
				.insert(schema.devices)
				.values({
					serialNumber,
					name: `Terminal ${ip}`,
					ipAddress: ip,
					isOnline: true,
					lastSeen: now,
				})
				.returning();
			if (device)
				await tx.insert(schema.deviceCommands).values({
					deviceId: device.id,
					command: "DATA QUERY USERINFO",
				});
			return device;
		});
	}
	async findClaims(filter: PageParams = {}) {
		const pagination = normalizePageParams(filter);
		const where = eq(schema.admsDeviceClaims.status, "PENDING");
		const data = await this.db
			.select()
			.from(schema.admsDeviceClaims)
			.where(where)
			.orderBy(desc(schema.admsDeviceClaims.lastSeen))
			.limit(pagination.limit)
			.offset(pagination.offset);
		const [{ count: total = 0 } = { count: 0 }] = await this.db
			.select({ count: count() })
			.from(schema.admsDeviceClaims)
			.where(where);
		return { data, meta: createPageMeta(total, pagination) };
	}
	async approveClaim(id: number, deviceId: number, userId: number) {
		return this.db.transaction(async (tx) => {
			const [claim] = await tx
				.select()
				.from(schema.admsDeviceClaims)
				.where(
					and(
						eq(schema.admsDeviceClaims.id, id),
						eq(schema.admsDeviceClaims.status, "PENDING"),
					),
				);
			if (!claim)
				throw new ApiError(404, "Permintaan perangkat tidak ditemukan");
			const [device] = await tx
				.select({ id: schema.devices.id })
				.from(schema.devices)
				.where(eq(schema.devices.id, deviceId));
			if (!device)
				throw new ApiError(404, `Device with ID ${deviceId} not found`);
			const now = new Date();
			await tx
				.update(schema.admsDeviceClaims)
				.set({ status: "REJECTED", resolvedBy: userId, resolvedAt: now })
				.where(
					and(
						eq(schema.admsDeviceClaims.sourceIp, claim.sourceIp),
						eq(schema.admsDeviceClaims.status, "APPROVED"),
					),
				);
			const [approved] = await tx
				.update(schema.admsDeviceClaims)
				.set({
					deviceId,
					status: "APPROVED",
					resolvedBy: userId,
					resolvedAt: now,
				})
				.where(eq(schema.admsDeviceClaims.id, id))
				.returning();
			return approved;
		});
	}
	async registerClaim(id: number, userId: number) {
		return this.db.transaction(async (tx) => {
			const [claim] = await tx
				.select()
				.from(schema.admsDeviceClaims)
				.where(
					and(
						eq(schema.admsDeviceClaims.id, id),
						eq(schema.admsDeviceClaims.status, "PENDING"),
					),
				);
			if (!claim)
				throw new ApiError(404, "Permintaan perangkat tidak ditemukan");
			const now = new Date();
			const [device] = await tx
				.insert(schema.devices)
				.values({
					serialNumber: `NO-SN-${claim.id}`,
					name: `Terminal ${claim.sourceIp}`,
					ipAddress: claim.sourceIp,
					isOnline: true,
					lastSeen: now,
				})
				.returning();
			if (!device) throw new ApiError(500, "Failed to create device");
			await tx.insert(schema.deviceCommands).values({
				deviceId: device.id,
				command: "DATA QUERY USERINFO",
			});
			await tx
				.update(schema.admsDeviceClaims)
				.set({
					deviceId: device.id,
					status: "APPROVED",
					resolvedBy: userId,
					resolvedAt: now,
				})
				.where(eq(schema.admsDeviceClaims.id, id));
			return device;
		});
	}
	updateDeviceStatus(sn: string, ip: string, deviceId?: number) {
		return this.db
			.update(schema.devices)
			.set({
				isOnline: true,
				lastSeen: new Date(),
				ipAddress: ip,
				updatedAt: new Date(),
			})
			.where(
				deviceId
					? eq(schema.devices.id, deviceId)
					: eq(schema.devices.serialNumber, sn),
			);
	}
	updateStamp(deviceId: number, stamp: string) {
		return this.db
			.update(schema.devices)
			.set({ stamp, updatedAt: new Date() })
			.where(eq(schema.devices.id, deviceId));
	}
	updateOpStamp(deviceId: number, opStamp: string) {
		return this.db
			.update(schema.devices)
			.set({ opStamp, updatedAt: new Date() })
			.where(eq(schema.devices.id, deviceId));
	}
	async getPendingCommands(sn: string, deviceId?: number, info?: string) {
		const [device] = await this.db
			.select()
			.from(schema.devices)
			.where(
				deviceId
					? eq(schema.devices.id, deviceId)
					: eq(schema.devices.serialNumber, sn),
			);
		if (!device) return "OK";

		if (info) {
			const parts = info.split(",");
			await this.db
				.update(schema.devices)
				.set({
					firmwareVersion: parts[0] || null,
					totalUsers: parts[1] ? Number(parts[1]) : null,
					totalFingerprints: parts[2] ? Number(parts[2]) : null,
					totalAttendances: parts[3] ? Number(parts[3]) : null,
					ipAddress: parts[4] || device.ipAddress,
					rawData: info,
					updatedAt: new Date(),
				})
				.where(eq(schema.devices.id, device.id));
		}
		// Command PENDING yang tidak pernah di-ack (mis. perintah terakhir di batch
		// tidak diproses terminal) ditandai ERROR agar tidak dikirim ulang selamanya.
		const stale = new Date(
			Date.now() - Number(process.env.COMMAND_ACK_TIMEOUT_MS || 300_000),
		);
		await this.db
			.update(schema.deviceCommands)
			.set({ status: "ERROR", updatedAt: new Date() })
			.where(
				and(
					eq(schema.deviceCommands.deviceId, device.id),
					eq(schema.deviceCommands.status, "PENDING"),
					lte(schema.deviceCommands.createdAt, stale),
				),
			);
		// ponytail: sejator parity — do NOT mark commands as SENT on getrequest.
		// The terminal polls getrequest repeatedly; if it sees OK (empty) on the
		// next poll before acking, it may abort command execution. Keeping
		// commands PENDING until devicecmd ack ensures the terminal always
		// receives the command on every poll, matching sejator behavior.
		// Kirim satu command per poll: firmware ZKTeco hanya mengeksekusi baris
		// pertama, batch multi-baris membuat sisa perintah tidak pernah dijalankan.
		const [command] = await this.db
			.select()
			.from(schema.deviceCommands)
			.where(
				and(
					eq(schema.deviceCommands.deviceId, device.id),
					eq(schema.deviceCommands.status, "PENDING"),
				),
			)
			.orderBy(asc(schema.deviceCommands.id))
			.limit(1);
		if (!command) return "OK";
		this.logger.info(
			`[ADMS] getrequest sn=${sn} deviceId=${device.id} -> C:${command.id}:${command.command}`,
		);
		return `C:${command.id}:${command.command}`;
	}
	async ackCommand(
		id: number,
		success: boolean,
		sn: string,
		deviceId?: number,
		rawBody?: string,
	) {
		const [device] = await this.db
			.select({
				id: schema.devices.id,
				deviceTimezone: schema.devices.deviceTimezone,
			})
			.from(schema.devices)
			.where(
				deviceId
					? eq(schema.devices.id, deviceId)
					: eq(schema.devices.serialNumber, sn),
			);
		if (!device) return;
		this.logger.info(
			`[ADMS] devicecmd sn=${sn} deviceId=${device.id} id=${id} return=${success ? 0 : 1}`,
		);
		await this.db
			.update(schema.deviceCommands)
			.set({ status: success ? "COMPLETED" : "ERROR", updatedAt: new Date() })
			.where(
				and(
					eq(schema.deviceCommands.id, id),
					eq(schema.deviceCommands.deviceId, device.id),
				),
			);

		if (rawBody) {
			const fields = Object.fromEntries(
				rawBody
					.split(/[\n&]/)
					.map((part) => {
						const i = part.indexOf("=");
						return [
							part.slice(0, i).trim().toLowerCase(),
							part.slice(i + 1).trim(),
						];
					})
					.filter(([key]) => key),
			);
			const ADMS_DATETIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
			if (fields.cmd === "VERIFY SUM" && fields.attlogsum) {
				const attlogSum = Number(fields.attlogsum);
				const startTime = fields.starttime;
				const endTime = fields.endtime;
				if (
					Number.isFinite(attlogSum) &&
					attlogSum > 0 &&
					startTime &&
					endTime &&
					ADMS_DATETIME_RE.test(startTime) &&
					ADMS_DATETIME_RE.test(endTime)
				) {
					const parsedStart = parseDeviceTimestamp(
						startTime,
						device.deviceTimezone,
					);
					const parsedEnd = parseDeviceTimestamp(
						endTime,
						device.deviceTimezone,
					);
					if (
						!Number.isNaN(parsedStart.getTime()) &&
						!Number.isNaN(parsedEnd.getTime())
					) {
						const attendanceCount = await this.db
							.select({ count: sql<number>`count(*)::int` })
							.from(schema.attendanceLogs)
							.where(
								and(
									eq(schema.attendanceLogs.deviceId, device.id),
									gte(schema.attendanceLogs.timestamp, parsedStart),
									lte(schema.attendanceLogs.timestamp, parsedEnd),
								),
							);
						if (attlogSum > (attendanceCount[0]?.count ?? 0)) {
							await this.db.insert(schema.deviceCommands).values({
								deviceId: device.id,
								command: `DATA QUERY ATTLOG StartTime=${startTime}\tEndTime=${endTime}`,
							});
						}
					}
				}
			}
		}
	}
	async handleLogData(sn: string, raw: string, deviceId?: number) {
		const [device] = await this.db
			.select()
			.from(schema.devices)
			.where(
				deviceId
					? eq(schema.devices.id, deviceId)
					: eq(schema.devices.serialNumber, sn),
			);
		let queued = 0;
		const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
		this.logger.info(
			`[ATTLOG] handleLogData sn=${sn} deviceId=${deviceId ?? "none"} lines=${lines.length}`,
		);
		for (const line of lines) {
			try {
				let pin: string | undefined;
				let timestamp: Date;
				let type: "IN" | "OUT";
				if (line.includes("=")) {
					const fields = Object.fromEntries(
						line
							.split("	")
							.map((part) => {
								const i = part.indexOf("=");
								return [part.slice(0, i).trim(), part.slice(i + 1).trim()];
							})
							.filter(([key]) => key),
					);
					pin = fields.PIN || fields.Pin;
					const time = fields.Time || fields.time;
					if (!pin || !time) continue;
					timestamp = parseDeviceTimestamp(time, device?.deviceTimezone);
					const rawType =
						fields.type ?? fields.Type ?? fields.status ?? fields.Status;
					type = ["1", "2", "5"].includes(rawType ?? "") ? "OUT" : "IN";
				} else {
					const parts = line.split("	");
					if (parts.length < 3) continue;
					pin = parts[0]?.trim();
					timestamp = parseDeviceTimestamp(
						parts[1]?.trim() ?? "",
						device?.deviceTimezone,
					);
					const rawType = parts[2]?.trim() ?? "0";
					type = ["1", "2", "5"].includes(rawType)
						? ("OUT" as const)
						: ("IN" as const);
				}
				if (!pin || Number.isNaN(timestamp.getTime())) continue;
				let [employee] = await this.db
					.select()
					.from(schema.employees)
					.where(
						or(
							eq(schema.employees.biometricId, pin),
							eq(schema.employees.employeeCode, pin),
						),
					);
				if (!employee) {
					const [created] = await this.db
						.insert(schema.employees)
						.values({
							employeeCode: pin,
							name: `Pegawai ${pin}`,
							biometricId: pin,
							biometricSyncedAt: new Date(),
						})
						.onConflictDoNothing({ target: schema.employees.biometricId })
						.returning();
					if (created) employee = created;
					else {
						[employee] = await this.db
							.select()
							.from(schema.employees)
							.where(eq(schema.employees.biometricId, pin));
					}
				}
				if (!employee) {
					this.logger.warn(
						`Biometric PIN could not be resolved: ${pin} (device: ${device?.name ?? sn})`,
					);
					continue;
				}
				const duplicate = await this.db
					.select({ id: schema.attendanceLogs.id })
					.from(schema.attendanceLogs)
					.where(
						and(
							eq(schema.attendanceLogs.employeeId, employee.id),
							eq(schema.attendanceLogs.timestamp, timestamp),
							eq(schema.attendanceLogs.type, type),
						),
					);
				if (duplicate.length) continue;
				const status = await this.shifts.evaluateAttendance({
					employeeId: employee.id,
					shiftIds: employee.shiftIds,
					timestamp,
					type,
				});
				await this.queue.add(
					"process-log",
					{
						sn,
						log: {
							employeeId: employee.id,
							deviceId: device?.id ?? null,
							timestamp,
							type,
							status,
						},
					},
					{
						jobId: `${employee.id}-${timestamp.getTime()}-${type}`,
						attempts: 5,
						backoff: { type: "exponential", delay: 1000 },
						removeOnComplete: 1000,
						removeOnFail: 5000,
					},
				);
				this.logger.info(
					`[ATTLOG] enqueued pin=${pin} emp=${employee.id} ts=${timestamp.toISOString()} type=${type} status=${status}`,
				);
				queued++;
			} catch (error) {
				this.logger.warn(
					`[ATTLOG] line rejected: ${line.substring(0, 80)}`,
					error,
				);
			}
		}
		return `OK: ${queued}`;
	}
	async handleOplog(sn: string, raw: string, deviceId?: number) {
		const [device] = await this.db
			.select({ id: schema.devices.id })
			.from(schema.devices)
			.where(
				deviceId
					? eq(schema.devices.id, deviceId)
					: eq(schema.devices.serialNumber, sn),
			);
		if (!device) return "OK";
		for (const line of raw.split("\n").filter(Boolean)) {
			if (!/^OPLOG/i.test(line)) continue;
			const parts = line.split("	");
			if (parts.length < 5) continue;
			const type = parseInt((parts[0] ?? "").replace(/\D+/g, ""), 10);
			const newUserId = parts[3]?.trim() ?? "";
			if (!newUserId) continue;
			if (type === 9) {
				await this.db
					.insert(schema.deviceCommands)
					.values({
						deviceId: device.id,
						command: `DATA DELETE USERINFO PIN=${newUserId}`,
					})
					.onConflictDoNothing();
			} else if ([4, 30, 36, 70, 71].includes(type)) {
				await this.db
					.insert(schema.deviceCommands)
					.values({
						deviceId: device.id,
						command: `DATA QUERY USERINFO PIN=${newUserId}`,
					})
					.onConflictDoNothing();
			}
		}
		return "OK";
	}
	async handleUserData(_sn: string, raw: string) {
		let synced = 0;
		for (const rawLine of raw.split("\n").filter(Boolean)) {
			const fields = Object.fromEntries(
				rawLine
					.replace(/^USER\s+/i, "")
					.split("\t")
					.map((part) => {
						const i = part.indexOf("=");
						return [part.slice(0, i), part.slice(i + 1)];
					})
					.filter(([key]) => key),
			);
			const pin = fields.PIN || fields["USER PIN"] || fields.UserId,
				name = fields.Name || fields.name;
			if (!pin) continue;
			let [employee] = await this.db
				.select()
				.from(schema.employees)
				.where(
					or(
						eq(schema.employees.biometricId, pin),
						eq(schema.employees.employeeCode, pin),
					),
				);
			if (!employee && name) {
				const byName = await this.db
					.select()
					.from(schema.employees)
					.where(
						sql`lower(trim(${schema.employees.name})) = lower(trim(${name}))`,
					)
					.limit(2);
				if (byName.length === 1 && !byName[0]?.biometricId)
					employee = byName[0];
				else if (byName.length === 1 && byName[0]?.biometricId !== pin) {
					this.logger.warn(
						`Biometric PIN mismatch skipped: ${pin} (${byName[0]?.name})`,
					);
					continue;
				}
			}
			if (!employee && name)
				await this.db.insert(schema.employees).values({
					employeeCode: pin,
					name,
					biometricId: pin,
					biometricSyncedAt: new Date(),
				});
			else if (employee)
				await this.db
					.update(schema.employees)
					.set({
						...(name && employee.name.startsWith("Pegawai ") ? { name } : {}),
						...(employee.biometricId ? {} : { biometricId: pin }),
						biometricSyncedAt: new Date(),
						updatedAt: new Date(),
					})
					.where(eq(schema.employees.id, employee.id));
			synced++;
		}
		return `OK: ${synced}`;
	}
	async handleFingerprintData(sn: string, raw: string) {
		const [device] = await this.db
			.select()
			.from(schema.devices)
			.where(eq(schema.devices.serialNumber, sn));
		if (!device) return "OK";
		let saved = 0;
		for (const line of raw.split("\n").filter(Boolean)) {
			const fields = Object.fromEntries(
				line
					.replace(/^FP\s+/i, "")
					.split("\t")
					.map((part) => {
						const i = part.indexOf("=");
						return [part.slice(0, i).trim(), part.slice(i + 1).trim()];
					})
					.filter(([key]) => key),
			);
			if (!fields.PIN || !fields.FID) continue;
			const [existing] = await this.db
				.select()
				.from(schema.fingerprintTemplates)
				.where(
					and(
						eq(schema.fingerprintTemplates.deviceId, device.id),
						eq(schema.fingerprintTemplates.userId, fields.PIN),
						eq(schema.fingerprintTemplates.fid, fields.FID),
					),
				);
			const data = {
				deviceId: device.id,
				userId: fields.PIN,
				fid: fields.FID,
				size: fields.Size ? Number(fields.Size) : null,
				valid: fields.Valid !== "0",
				template: fields.TMP || null,
			};
			if (existing)
				await this.db
					.update(schema.fingerprintTemplates)
					.set({ ...data, updatedAt: new Date() })
					.where(eq(schema.fingerprintTemplates.id, existing.id));
			else await this.db.insert(schema.fingerprintTemplates).values(data);
			saved++;
		}
		return `OK: ${saved}`;
	}
	async handlePhotoUpload(
		sn: string,
		pin: string,
		fileName: string,
		data: Buffer,
	) {
		const { mkdir, writeFile } = await import("node:fs/promises");
		const path = await import("node:path");
		const MAX_PHOTO_BYTES = Number(process.env.MAX_PHOTO_BYTES) || 5_242_880;
		if (!data.byteLength || data.byteLength > MAX_PHOTO_BYTES) {
			throw new ApiError(413, "Photo exceeds size limit");
		}
		const isJpeg =
			data.length >= 3 &&
			data[0] === 0xff &&
			data[1] === 0xd8 &&
			data[2] === 0xff;
		const isPng =
			data.length >= 8 &&
			data[0] === 0x89 &&
			data[1] === 0x50 &&
			data[2] === 0x4e &&
			data[3] === 0x47;
		const isWebp =
			data.length >= 12 &&
			data.subarray(0, 4).toString("ascii") === "RIFF" &&
			data.subarray(8, 12).toString("ascii") === "WEBP";
		if (!isJpeg && !isPng && !isWebp) {
			throw new ApiError(400, "Invalid image format");
		}
		const safeSn = sn.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
		const safePin = pin.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
		if (!safeSn || !safePin) {
			throw new ApiError(400, "Invalid device or PIN identifier");
		}
		const allowedExt = new Set([".jpg", ".jpeg", ".png", ".webp"]);
		const rawBase = path
			.basename(fileName || `${Date.now()}.jpg`)
			.replace(/[^a-zA-Z0-9._-]/g, "_");
		const parsedExt = path.extname(rawBase).toLowerCase();
		const fallbackExt = isPng ? ".png" : isWebp ? ".webp" : ".jpg";
		const safeExt = allowedExt.has(parsedExt) ? parsedExt : fallbackExt;
		const safeStem = (
			path.basename(rawBase, parsedExt).replace(/^\.+/, "") || `${Date.now()}`
		).slice(0, 80);
		const safeFile = `${safeStem}${safeExt}`;
		const uploadsRoot = path.resolve(process.cwd(), "uploads");
		const dir = path.resolve(uploadsRoot, safeSn, safePin);
		const targetFile = path.resolve(dir, safeFile);
		if (
			!dir.startsWith(uploadsRoot + path.sep) ||
			!targetFile.startsWith(dir + path.sep)
		) {
			throw new ApiError(400, "Invalid upload path");
		}
		await mkdir(dir, { recursive: true });
		await writeFile(targetFile, data);
		const photoUrl = `/uploads/${safeSn}/${safePin}/${safeFile}`;
		const [device] = await this.db
			.select()
			.from(schema.devices)
			.where(eq(schema.devices.serialNumber, sn));
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(
				or(
					eq(schema.employees.biometricId, pin),
					eq(schema.employees.employeeCode, pin),
				),
			);
		if (employee && device) {
			const earliest = new Date(Date.now() - 10 * 60_000);
			const [log] = await this.db
				.select({ id: schema.attendanceLogs.id })
				.from(schema.attendanceLogs)
				.where(
					and(
						eq(schema.attendanceLogs.employeeId, employee.id),
						eq(schema.attendanceLogs.deviceId, device.id),
						gte(schema.attendanceLogs.timestamp, earliest),
						sql`${schema.attendanceLogs.photoUrl} IS NULL`,
					),
				)
				.orderBy(desc(schema.attendanceLogs.timestamp))
				.limit(1);
			if (log)
				await this.db
					.update(schema.attendanceLogs)
					.set({ photoUrl })
					.where(eq(schema.attendanceLogs.id, log.id));
			else
				this.logger.warn(
					`Orphan attendance photo stored for review: ${photoUrl}`,
				);
		}
	}
}
