import * as schema from "@adms/database";
import {
	CreateDeviceSchema,
	CreateEmployeeSchema,
	CreateHolidaySchema,
	CreateShiftSchema,
	RoleSchema,
	SendCommandSchema,
	UpdateDeviceSchema,
	UpdateEmployeeSchema,
	UpdateHolidaySchema,
	UpdateShiftSchema,
} from "@adms/shared-types";
import type { NextRequest } from "next/server";
import { z } from "zod";
import {
	ApiError,
	dateRangeBound,
	dateValue,
	handle,
	parseWith,
	positiveInt,
	requireRole,
} from "@/lib/server/api";
import { readSession } from "@/lib/server/auth";
import {
	adms,
	attendanceLogs,
	audit,
	devices,
	employees,
	holidays,
	jaspel,
	leaves,
	reports,
	settings,
	shifts,
	users,
} from "@/lib/server/container";
import {
	extractClientIp,
	publicSearchRateLimiter,
	selfCheckRateLimiter,
} from "@/lib/server/login-rate-limit";
import {
	getOpenWaStatus,
	loadOpenWaConfig,
	notifyOpenWaLeaveCreated,
	notifyOpenWaLeaveReviewed,
	sendOpenWaTestMessage,
	syncOpenWaWebhook,
} from "@/lib/server/openwa";

export const runtime = "nodejs";
const admin = ["ADMIN"] as const;
const managers = ["ADMIN", "HRD"] as const;
const managerOnlyResources = new Set([
	"employees",
	"devices",
	"shifts",
	"holidays",
	"reports",
	"jaspel",
]);
const bulkShiftSchema = z
	.object({
		employeeIds: z.array(z.number().int().positive()).optional(),
		allEmployees: z.boolean().optional(),
		shiftIds: z.array(z.number().int().positive()).min(1),
	})
	.refine(
		(data) =>
			data.allEmployees || (data.employeeIds && data.employeeIds.length > 0),
		{
			message: "Pilih pegawai atau aktifkan opsi semua pegawai",
			path: ["employeeIds"],
		},
	);
const leaveSchema = z.object({
	employeeId: z.number().int().positive().optional(),
	type: z.enum(["ANNUAL", "SICK", "PERMISSION", "MATERNITY", "OTHER"]),
	startDate: z.string().date(),
	endDate: z.string().date(),
	reason: z.string().max(2000).optional(),
});
const leaveQuotasSchema = z.object({
	annual: z.number().int().min(0).max(366),
	sick: z.number().int().min(0).max(366),
	permission: z.number().int().min(0).max(366),
	maternity: z.number().int().min(0).max(366),
});
const selfCheckVerifySchema = z.object({
	employeeId: z.number().int().positive(),
	employeeCode: z
		.string()
		.trim()
		.min(1, "NIP atau kode pegawai wajib diisi")
		.max(64),
	month: z.number().int().min(1).max(12).optional(),
	year: z.number().int().min(2000).max(2100).optional(),
});
const manualLogSchema = z.object({
	employeeId: z.number().int().positive(),
	timestamp: z.string(),
	type: z.enum(["IN", "OUT"]),
});
const correctionSchema = z.object({
	attendanceLogId: z.number().int().positive(),
	timestamp: z.string(),
	reason: z.string().min(5).max(2000),
	type: z.enum(["IN", "OUT"]).optional(),
});
const reviewSchema = z.object({
	note: z.string().max(2000).optional(),
	rejectionReason: z.string().max(2000).optional(),
});
const jaspelVariableSchema = z.object({
	jenisKetenagaanPoin: z.number().nonnegative(),
	masaKerja: z.number().int().nonnegative(),
	masaKerjaPoin: z.number().nonnegative(),
	rangkapTugas: z.number().nonnegative(),
	tanggungJawabKlaster: z.number().nonnegative(),
});
const jaspelCalculateSchema = z.object({
	month: z.number().int().min(1).max(12),
	year: z.number().int().min(2000).max(2200),
	totalFund: z.number().int().nonnegative(),
	pendapatan: z.number().int().nonnegative().optional(),
	operasional: z.number().int().nonnegative().optional(),
	namaPuskesmas: z.string().max(255).optional(),
});
const userCreateSchema = z.object({
	email: z.string().email(),
	name: z.string().min(1).max(255),
	role: RoleSchema,
	password: z.string().min(12),
});
const userUpdateSchema = userCreateSchema
	.omit({ password: true })
	.partial()
	.refine((value) => Object.keys(value).length > 0);
const resetSchema = z.object({ password: z.string().min(12) });

const segments = (request: NextRequest) =>
	request.nextUrl.pathname
		.replace(/^\/api\/?/, "")
		.split("/")
		.filter(Boolean);
const idAt = (parts: string[], index = 1) => positiveInt(parts[index] ?? null);
const pageParams = (request: NextRequest) => ({
	page: request.nextUrl.searchParams.get("page")
		? positiveInt(request.nextUrl.searchParams.get("page"))
		: undefined,
	limit: request.nextUrl.searchParams.get("limit")
		? positiveInt(request.nextUrl.searchParams.get("limit"))
		: undefined,
	search: request.nextUrl.searchParams.get("search") || undefined,
});
const period = (request: NextRequest) => ({
	month: positiveInt(request.nextUrl.searchParams.get("month")),
	year: positiveInt(request.nextUrl.searchParams.get("year")),
});
const logFilter = (request: NextRequest) => {
	const p = request.nextUrl.searchParams;
	const fromRaw = p.get("from") || p.get("startDate");
	const toRaw = p.get("to") || p.get("endDate");
	return {
		from: fromRaw ? dateRangeBound(fromRaw, "start", "from") : undefined,
		to: toRaw ? dateRangeBound(toRaw, "end", "to") : undefined,
		status: p.get("status") || undefined,
		deviceId: p.get("deviceId") ? positiveInt(p.get("deviceId")) : undefined,
		limit: p.get("limit") ? positiveInt(p.get("limit")) : undefined,
		page: p.get("page") ? positiveInt(p.get("page")) : undefined,
		search: p.get("search") || undefined,
	};
};
async function resolveEmployeeId(
	user: Awaited<ReturnType<typeof readSession>>,
) {
	return employees.resolveEmployeeId(user.userId);
}
async function readValidSession(request: NextRequest) {
	const session = await readSession(request);
	const currentUser = await users.findOne(session.userId);
	if (
		!currentUser ||
		currentUser.sessionVersion !== (session.sessionVersion ?? 0)
	)
		throw new ApiError(401, "Sesi tidak berlaku lagi");
	return session;
}
async function audited<T>(
	userId: number,
	action: string,
	target: string,
	details: Record<string, unknown>,
	fn: () => Promise<T>,
) {
	const result = await fn();
	await audit.record({ userId, action, target, details });
	return result;
}
function xlsx(
	workbook: Awaited<ReturnType<typeof reports.generateExcel>>,
	filename: string,
) {
	return workbook.xlsx.writeBuffer().then(
		(bytes) =>
			new Response(Buffer.from(bytes), {
				headers: {
					"content-type":
						"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
					"content-disposition": `attachment; filename=${filename}`,
				},
			}),
	);
}

function requestPublicOrigin(request: NextRequest): string {
	const proto =
		request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ||
		request.nextUrl.protocol.replace(":", "");
	const host =
		request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
		request.headers.get("host")?.trim() ||
		request.nextUrl.host;
	return host ? `${proto}://${host}` : request.nextUrl.origin;
}

export async function GET(request: NextRequest) {
	return handle(request, async () => {
		const path = segments(request);
		if (!path.length) return { message: "Next.js ADMS API berjalan" };
		if (path[0] === "health-db") {
			const result = await schema.db.execute("SELECT 1 as ok");
			return { status: result.rows.length > 0 ? "ok" : "error" };
		}
		if (path[0] === "public") {
			if (path[1] === "institution") {
				return { name: await settings.getInstitutionName() };
			}
			if (path[1] === "self-check" && path[2] === "employees") {
				await publicSearchRateLimiter.check(extractClientIp(request));
				const q = request.nextUrl.searchParams.get("q") ?? "";
				return { data: await reports.searchPublicEmployees(q) };
			}
			throw new ApiError(404, "Route not found");
		}
		const user = await readValidSession(request);
		if (managerOnlyResources.has(path[0] ?? ""))
			requireRole(user, [...managers]);
		switch (path[0]) {
			case "users":
				requireRole(user, [...admin]);
				return path[1]
					? users.findPublicOne(idAt(path))
					: users.findAll(pageParams(request));
			case "audit-logs":
				requireRole(user, [...admin]);
				return audit.findAll(pageParams(request));
			case "employees":
				return path[1]
					? employees.findOne(idAt(path))
					: employees.findAll(pageParams(request));
			case "devices":
				if (path[1] === "claims") {
					requireRole(user, [...admin]);
					return adms.findClaims(pageParams(request));
				}
				return path[2] === "commands"
					? devices.getCommands(idAt(path), pageParams(request))
					: path[1]
						? devices.findOne(idAt(path))
						: devices.findAll(pageParams(request));
			case "shifts":
				return path[1]
					? shifts.findOne(idAt(path))
					: shifts.findAll(pageParams(request));
			case "holidays":
				return holidays.findAll(pageParams(request));
			case "leaves": {
				const employeeId =
					user.role === "USER"
						? await resolveEmployeeId(user)
						: request.nextUrl.searchParams.get("employeeId")
							? positiveInt(request.nextUrl.searchParams.get("employeeId"))
							: undefined;
				if (path[1] === "summary") {
					const rawYear = request.nextUrl.searchParams.get("year");
					const parsedYear = rawYear
						? Number(rawYear)
						: new Date().getFullYear();
					if (
						!Number.isInteger(parsedYear) ||
						parsedYear < 2000 ||
						parsedYear > 2100
					) {
						throw new ApiError(400, "Invalid year parameter");
					}
					return leaves.getSummary({
						year: parsedYear,
						employeeId,
						search: request.nextUrl.searchParams.get("search") || undefined,
					});
				}
				return leaves.findAll({ ...pageParams(request), employeeId });
			}
			case "attendance-corrections":
				requireRole(user, [...managers]);
				return attendanceLogs.findCorrections(pageParams(request));
			case "attendance-logs": {
				if (path[1] === "stats") {
					requireRole(user, [...managers]);
					return attendanceLogs.getStats();
				}
				const filter = {
					...logFilter(request),
					...(user.role === "USER"
						? { employeeId: await resolveEmployeeId(user) }
						: {}),
				};
				if (path[0] === "attendance-logs" && path[1] === "export") {
					const workbook = await attendanceLogs.generateExcel(filter);
					return xlsx(workbook, "Log-Absensi.xlsx");
				}
				return attendanceLogs.findAll(filter);
			}
			case "reports": {
				if (path[1] === "available-periods")
					return reports.getAvailablePeriods();
				const { month, year } = period(request);
				if (path[1] === "summary")
					return reports.getMonthlySummary(month, year, pageParams(request));
				if (path[1] === "daily-recap" && path[2] !== "export")
					return reports.getDailyRecap(month, year, {
						...pageParams(request),
						employeeId: request.nextUrl.searchParams.get("employeeId")
							? positiveInt(request.nextUrl.searchParams.get("employeeId"))
							: undefined,
					});
				const workbook =
					path[1] === "daily-recap"
						? await reports.generateDailyRecapExcel(month, year)
						: await reports.generateExcel(month, year);
				return xlsx(
					workbook,
					`${path[1] === "daily-recap" ? "Rekap-Harian" : "Laporan-Absensi"}-${month}-${year}.xlsx`,
				);
			}
			case "jaspel":
				requireRole(user, [...managers]);
				if (path[1] === "history") return jaspel.getHistory();
				if (path[1] === "variables")
					return jaspel.getVariables(pageParams(request));
				if (path[1] === "distributions") {
					const p = period(request);
					return jaspel.getDistributions(p.month, p.year, pageParams(request));
				}
				if (path[1] === "export") {
					const p = period(request);
					return xlsx(
						await jaspel.generateExcel(p.month, p.year),
						`Jaspel-${p.month}-${p.year}.xlsx`,
					);
				}
				break;
			case "settings":
				requireRole(user, [...admin]);
				return settings.getAll();
			case "openwa":
				requireRole(user, [...admin]);
				if (path[1] === "status")
					return getOpenWaStatus(settings, requestPublicOrigin(request));
				break;
		}
		throw new ApiError(404, "Route not found");
	});
}

export async function POST(request: NextRequest) {
	return handle(request, async ({ body }) => {
		const path = segments(request);
		if (
			path[0] === "public" &&
			path[1] === "self-check" &&
			path[2] === "verify"
		) {
			const ip = extractClientIp(request);
			const data = parseWith(selfCheckVerifySchema, body);
			await selfCheckRateLimiter.check(ip, data.employeeId);
			const institutionName = await settings.getInstitutionName();
			return reports.verifyEmployeeSelfCheck({
				...data,
				institutionName,
			});
		}
		const user = await readValidSession(request);
		switch (path[0]) {
			case "users":
				requireRole(user, [...admin]);
				{
					const data = parseWith(userCreateSchema, body);
					return audited(
						user.userId,
						"CREATE",
						"users",
						{ email: data.email, role: data.role },
						() => users.create(data),
					);
				}
			case "employees":
				requireRole(user, [...managers]);
				if (path[1] === "bulk") {
					const data = z
						.array(CreateEmployeeSchema)
						.min(1)
						.parse(body)
						.map((item) => ({
							...item,
							shiftIds: item.shiftIds ?? [],
							isActive: item.isActive ?? true,
						}));
					const result = await employees.bulkCreate(data);
					await audit.record({
						userId: user.userId,
						action: "CREATE",
						target: "employees",
						details: { bulk: true, count: data.length },
					});
					return result;
				}
				if (path[1] === "sync-device") {
					const { deviceId } = z
						.object({ deviceId: z.number().int().positive() })
						.parse(body);
					return audited(
						user.userId,
						"COMMAND",
						"devices",
						{ deviceId, type: "user.sync" },
						async () => {
							await devices.sendCommand({ deviceId, type: "user.sync" });
							return { message: "Perintah sync user dikirim" };
						},
					);
				}
				{
					const data = parseWith(CreateEmployeeSchema, body);
					await employees.validateShiftIds(data.shiftIds ?? []);
					return audited(user.userId, "CREATE", "employees", {}, () =>
						employees.create({
							...data,
							shiftIds: data.shiftIds ?? [],
							isActive: data.isActive ?? true,
						}),
					);
				}
			case "devices":
				requireRole(user, [...admin]);
				if (path[1] === "claims" && path[3] === "register") {
					return audited(
						user.userId,
						"CREATE",
						"devices",
						{ claimId: idAt(path, 2) },
						() => adms.registerClaim(idAt(path, 2), user.userId),
					);
				}
				if (path[1] === "claims" && path[3] === "approve") {
					const deviceId = parseWith(
						z.object({ deviceId: z.number().int().positive() }),
						body,
					).deviceId;
					return audited(
						user.userId,
						"APPROVE",
						"adms-device-claims",
						{ claimId: idAt(path, 2), deviceId },
						() => adms.approveClaim(idAt(path, 2), deviceId, user.userId),
					);
				}
				if (path[1] === "command" || path[2] === "command") {
					const command = parseWith(
						SendCommandSchema,
						path[2] === "command"
							? { ...(body as object), deviceId: idAt(path) }
							: body,
					);
					return audited(
						user.userId,
						"COMMAND",
						"devices",
						{ deviceId: command.deviceId, type: command.type },
						() => devices.sendCommand(command),
					);
				}
				return audited(user.userId, "CREATE", "devices", {}, () =>
					devices.create(parseWith(CreateDeviceSchema, body)),
				);
			case "shifts":
				requireRole(user, [...managers]);
				{
					const data = parseWith(CreateShiftSchema, body);
					return audited(user.userId, "CREATE", "shifts", {}, () =>
						shifts.create({
							...data,
							isActive: data.isActive ?? true,
							toleranceMinutes: data.toleranceMinutes ?? 0,
							earlyOutTolerance: data.earlyOutTolerance ?? 0,
							workDays: data.workDays ?? [1, 2, 3, 4, 5],
						}),
					);
				}
			case "holidays":
				requireRole(user, [...managers]);
				{
					const result =
						path[1] === "sync"
							? await holidays.syncFromExternal(
									request.nextUrl.searchParams.get("year")
										? positiveInt(request.nextUrl.searchParams.get("year"))
										: undefined,
								)
							: await holidays.create(parseWith(CreateHolidaySchema, body));
					await audit.record({
						userId: user.userId,
						action: "CREATE",
						target: "holidays",
						details: { sync: path[1] === "sync" },
					});
					return result;
				}
			case "leaves": {
				const data = parseWith(leaveSchema, body);
				const employeeId =
					user.role === "USER"
						? await resolveEmployeeId(user)
						: data.employeeId;
				if (!employeeId) {
					throw new ApiError(400, "Pegawai wajib dipilih");
				}
				return audited(
					user.userId,
					"CREATE",
					"leaves",
					{ employeeId },
					async () => {
						const created = await leaves.create({ ...data, employeeId });
						if (created) {
							void notifyOpenWaLeaveCreated(settings, created);
						}
						return created;
					},
				);
			}
			case "attendance-corrections":
				requireRole(user, [...managers]);
				{
					const data = parseWith(correctionSchema, body);
					return audited(
						user.userId,
						"CREATE",
						"attendance-corrections",
						{ attendanceLogId: data.attendanceLogId },
						() =>
							attendanceLogs.createCorrection(
								data.attendanceLogId,
								user.userId,
								dateValue(data.timestamp, "timestamp"),
								data.reason,
								data.type,
							),
					);
				}
			case "attendance-logs":
				requireRole(user, [...managers]);
				{
					const data = parseWith(manualLogSchema, body);
					return audited(
						user.userId,
						"CREATE",
						"attendance-logs",
						{ manual: true, employeeId: data.employeeId },
						() =>
							attendanceLogs.createManualLog(
								data.employeeId,
								dateValue(data.timestamp, "timestamp"),
								data.type,
							),
					);
				}
			case "jaspel":
				requireRole(user, [...managers]);
				if (path[1] === "calculate") {
					const data = parseWith(jaspelCalculateSchema, body);
					return audited(user.userId, "CALCULATE", "jaspel", data, () =>
						jaspel.calculate(data.month, data.year, data.totalFund, {
							pendapatan: data.pendapatan,
							operasional: data.operasional,
							namaPuskesmas: data.namaPuskesmas,
						}),
					);
				}
				break;
			case "openwa":
				requireRole(user, [...admin]);
				if (path[1] === "test") {
					const data = parseWith(
						z.object({
							to: z.string().trim().min(5).max(100),
							message: z.string().max(1000).optional(),
						}),
						body,
					);
					return audited(user.userId, "TEST", "openwa", { to: data.to }, () =>
						sendOpenWaTestMessage(settings, data.to, data.message),
					);
				}
				if (path[1] === "sync-webhook") {
					const data = parseWith(
						z
							.object({
								webhookUrl: z.string().trim().max(500).optional(),
							})
							.optional(),
						body ?? {},
					);
					return audited(
						user.userId,
						"SYNC_WEBHOOK",
						"openwa",
						{ webhookUrl: data?.webhookUrl ?? null },
						() =>
							syncOpenWaWebhook(settings, {
								requestOrigin: requestPublicOrigin(request),
								overrideUrl: data?.webhookUrl || undefined,
							}),
					);
				}
				break;
		}
		throw new ApiError(404, "Route not found");
	});
}

export async function PATCH(request: NextRequest) {
	return handle(request, async ({ body }) => {
		const path = segments(request),
			user = await readValidSession(request);
		switch (path[0]) {
			case "users":
				requireRole(user, [...admin]);
				if (path[2] === "reset-password")
					return audited(
						user.userId,
						"RESET_PASSWORD",
						"users",
						{ id: idAt(path) },
						() =>
							users.resetPassword(
								idAt(path),
								parseWith(resetSchema, body).password,
							),
					);
				return audited(user.userId, "UPDATE", "users", { id: idAt(path) }, () =>
					users.adminUpdate(idAt(path), parseWith(userUpdateSchema, body)),
				);
			case "employees":
				requireRole(user, [...managers]);
				if (path[1] === "bulk" && path[2] === "shift") {
					const data = parseWith(bulkShiftSchema, body);
					return audited(
						user.userId,
						"UPDATE",
						"employees",
						{ bulk: true, shiftIds: data.shiftIds },
						() =>
							employees.bulkAssignShift(
								data.allEmployees ? null : data.employeeIds!,
								data.shiftIds,
							),
					);
				}
				{
					const data = parseWith(UpdateEmployeeSchema, body);
					return audited(
						user.userId,
						"UPDATE",
						"employees",
						{ id: idAt(path) },
						() => employees.update(idAt(path), data),
					);
				}
			case "devices":
				requireRole(user, [...admin]);
				if (path[1] === "block") {
					const deviceId = parseWith(
						z.object({ deviceId: z.number().int().positive() }),
						body,
					).deviceId;
					return audited(
						user.userId,
						"UPDATE",
						"devices",
						{ deviceId, blocked: true },
						() => devices.setBlocked(deviceId, true),
					);
				}
				if (path[1] === "unblock") {
					const deviceId = parseWith(
						z.object({ deviceId: z.number().int().positive() }),
						body,
					).deviceId;
					return audited(
						user.userId,
						"UPDATE",
						"devices",
						{ deviceId, blocked: false },
						() => devices.setBlocked(deviceId, false),
					);
				}
				return audited(
					user.userId,
					"UPDATE",
					"devices",
					{ id: idAt(path) },
					() => devices.update(idAt(path), parseWith(UpdateDeviceSchema, body)),
				);
			case "shifts":
				requireRole(user, [...managers]);
				return audited(
					user.userId,
					"UPDATE",
					"shifts",
					{ id: idAt(path) },
					() => shifts.update(idAt(path), parseWith(UpdateShiftSchema, body)),
				);
			case "holidays":
				requireRole(user, [...managers]);
				return audited(
					user.userId,
					"UPDATE",
					"holidays",
					{ id: idAt(path) },
					() =>
						holidays.update(idAt(path), parseWith(UpdateHolidaySchema, body)),
				);
			case "leaves":
				requireRole(user, [...managers]);
				if (path[1] === "quotas") {
					const data = parseWith(leaveQuotasSchema, body);
					return audited(user.userId, "UPDATE", "leave-quotas", data, () =>
						leaves.updateQuotas(data),
					);
				}
				if (path[2] === "approve" || path[2] === "reject") {
					const data = parseWith(reviewSchema, body ?? {});
					const nextStatus = path[2] === "approve" ? "APPROVED" : "REJECTED";
					return audited(
						user.userId,
						path[2].toUpperCase(),
						"leaves",
						{ id: idAt(path) },
						async () => {
							const updated = await leaves.setStatus(
								idAt(path),
								user.userId,
								nextStatus,
								data.rejectionReason,
							);
							if (updated) {
								void notifyOpenWaLeaveReviewed(
									settings,
									updated,
									nextStatus,
									data.rejectionReason,
								);
							}
							return updated;
						},
					);
				}
				break;
			case "attendance-corrections":
				requireRole(user, [...managers]);
				if (path[2] === "approve" || path[2] === "reject") {
					const data = parseWith(reviewSchema, body ?? {});
					return audited(
						user.userId,
						path[2].toUpperCase(),
						"attendance-corrections",
						{ id: idAt(path) },
						() =>
							attendanceLogs.reviewCorrection(
								idAt(path),
								user.userId,
								path[2] === "approve" ? "APPROVED" : "REJECTED",
								data.note,
							),
					);
				}
				break;
			case "jaspel":
				requireRole(user, [...managers]);
				if (["review", "finalize", "lock"].includes(path[1] ?? "")) {
					const data = parseWith(
						jaspelCalculateSchema.pick({ month: true, year: true }),
						body,
					);
					const status =
						path[1] === "review"
							? "REVIEWED"
							: path[1] === "finalize"
								? "FINAL"
								: "LOCKED";
					return audited(user.userId, status, "jaspel", data, () =>
						jaspel.transition(data.month, data.year, user.userId, status),
					);
				}
				if (path[1] === "unlock") {
					const data = parseWith(
						jaspelCalculateSchema.pick({ month: true, year: true }),
						body,
					);
					return audited(user.userId, "UNLOCK", "jaspel", data, () =>
						jaspel.unlock(data.month, data.year),
					);
				}
				break;
		}
		throw new ApiError(404, "Route not found");
	});
}

export async function PUT(request: NextRequest) {
	const path = segments(request);
	if (
		path[0] !== "settings" &&
		!(path[0] === "jaspel" && path[1] === "variables")
	) {
		return PATCH(request);
	}
	return handle(request, async ({ body }) => {
		const user = await readValidSession(request);
		if (path[0] === "settings") {
			requireRole(user, [...admin]);
			const parsed = parseWith(z.record(z.string(), z.string()), body);
			return audited(
				user.userId,
				"UPDATE",
				"settings",
				{ keys: Object.keys(parsed) },
				async () => {
					const result = await settings.setBulk(parsed);
					const cfg = await loadOpenWaConfig(settings);
					if (cfg.enabled && cfg.apiUrl) {
						try {
							const webhookSync = await syncOpenWaWebhook(settings, {
								requestOrigin: requestPublicOrigin(request),
							});
							return { ...result, webhookSync };
						} catch (error) {
							return {
								...result,
								webhookSync: {
									synced: false,
									mode: "gateway" as const,
									message:
										error instanceof Error
											? error.message
											: "Gagal menyinkronkan webhook OpenWA otomatis",
								},
							};
						}
					}
					return result;
				},
			);
		}
		requireRole(user, [...managers]);
		const data = parseWith(jaspelVariableSchema, body);
		return audited(
			user.userId,
			"UPDATE",
			"jaspel-variables",
			{ employeeId: idAt(path, 2) },
			() => jaspel.updateVariable(idAt(path, 2), data),
		);
	});
}
export async function DELETE(request: NextRequest) {
	return handle(request, async () => {
		const path = segments(request),
			user = await readValidSession(request);
		const id = idAt(path);
		switch (path[0]) {
			case "employees":
				requireRole(user, [...admin]);
				return audited(user.userId, "DELETE", "employees", { id }, () =>
					employees.remove(id),
				);
			case "devices":
				requireRole(user, [...admin]);
				return audited(user.userId, "DELETE", "devices", { id }, () =>
					devices.remove(id),
				);
			case "shifts":
				requireRole(user, [...managers]);
				return audited(user.userId, "DELETE", "shifts", { id }, () =>
					shifts.remove(id),
				);
			case "holidays":
				requireRole(user, [...managers]);
				return audited(user.userId, "DELETE", "holidays", { id }, () =>
					holidays.remove(id),
				);
			case "leaves":
				requireRole(user, [...managers]);
				return audited(user.userId, "DELETE", "leaves", { id }, () =>
					leaves.remove(id),
				);
			case "attendance-logs":
				requireRole(user, [...managers]);
				if (path[1] === "by-date") {
					const employeeId = positiveInt(
						request.nextUrl.searchParams.get("employeeId"),
					);
					const date = request.nextUrl.searchParams.get("date");
					if (!employeeId || !date)
						throw new ApiError(400, "employeeId and date are required");
					return audited(
						user.userId,
						"DELETE",
						"attendance-logs",
						{ employeeId, date },
						() => attendanceLogs.removeByDate(employeeId, date),
					);
				}
				return audited(user.userId, "DELETE", "attendance-logs", { id }, () =>
					attendanceLogs.remove(id),
				);
			case "jaspel": {
				requireRole(user, [...admin]);
				const p = period(request);
				return audited(user.userId, "DELETE", "jaspel", p, () =>
					jaspel.remove(p.month, p.year),
				);
			}
		}
		throw new ApiError(404, "Route not found");
	});
}
