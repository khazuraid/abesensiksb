import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import jwt from "jsonwebtoken";
import {
	buildDailyReportSummary,
	buildEmployeeMonthlyRecap,
	computeShiftClockInReminderWindow,
	computeShiftClockOutReminderWindow,
	evaluateScanForAlert,
	type ShiftRule,
	wibTimeStr,
} from "./attendance-rules.js";
import { workerCronSchedules } from "./cron.js";
import {
	clampInt,
	computeAntiBanDelayMs,
	computeTypingDurationMs,
	extractOpenWaMessageId,
	formatWhatsAppChatId,
	isWithinQuietHours,
	normalizeOpenWaBaseUrl,
	normalizeWhatsappNumber,
	parseMonthYearArgs,
	parseOpenWaIncomingEvent,
	pickGreeting,
	resolveWorkerOpenWaWebhookUrl,
	verifyOpenWaHmacSignature,
	verifyOpenWaWebhookSecret,
} from "./openwa.js";
import { formatWebhookPayload, processAttendanceJob } from "./processor.js";
import {
	authorizeSocket,
	isPrivateOrReservedIp,
	isSafeWebhookUrl,
	webhookHeaders,
} from "./security.js";
import { escapeTelegramHtml } from "./telegram.js";

const secret = "test-secret";

test("socket auth accepts valid JWT", () => {
	const token = jwt.sign({ sub: 1, role: "ADMIN" }, secret, {
		audience: "worker-socket",
	});
	assert.deepEqual(authorizeSocket(token, secret), {
		userId: 1,
		role: "ADMIN",
	});
});

test("socket auth rejects missing and invalid JWT", () => {
	assert.throws(() => authorizeSocket(undefined, secret), /Unauthorized/);
	assert.throws(() => authorizeSocket("invalid", secret), /Unauthorized/);
	assert.throws(
		() => authorizeSocket(jwt.sign({ sub: 1, role: "ADMIN" }, secret), secret),
		/Unauthorized/,
	);
});

test("worker schedules Telegram and OpenWA operational checks in WIB", () => {
	assert.deepEqual(workerCronSchedules, {
		missingClockInReminder: "*/5 * * * *",
		dailyReport: "30 17 * * *",
		missingClockOut: "*/5 * * * *",
		anomalousCheckin: "0 0,1,2,3,4 * * *",
		deviceDowntime: "*/10 * * * *",
		deviceCapacity: "0 12 * * *",
	});
});

test("OpenWA anti-ban computes jittered delay, batch cooldown, quiet hours, typing duration, and greeting variations", () => {
	const cfg = {
		enabled: true,
		minDelaySec: 4,
		maxDelaySec: 12,
		maxPerHour: 40,
		maxPerDay: 200,
		batchSize: 10,
		batchPauseSec: 60,
		recipientCooldownSec: 30,
		quietStart: "21:30",
		quietEnd: "05:30",
		checkNumberBeforeSend: true,
		simulateTyping: true,
		messageVariation: true,
	};
	assert.equal(
		computeAntiBanDelayMs(cfg, 0, () => 0),
		4000,
	);
	assert.equal(
		computeAntiBanDelayMs(cfg, 1, () => 0.5),
		8000,
	);
	assert.equal(
		computeAntiBanDelayMs(cfg, 10, () => 0),
		64000,
	);
	assert.equal(isWithinQuietHours("22:00", "21:30", "05:30"), true);
	assert.equal(isWithinQuietHours("04:15", "21:30", "05:30"), true);
	assert.equal(isWithinQuietHours("08:00", "21:30", "05:30"), false);
	assert.equal(isWithinQuietHours("14:00", "13:00", "15:00"), true);
	assert.equal(
		computeTypingDurationMs(20, () => 0),
		1200,
	);
	assert.equal(
		computeTypingDurationMs(400, () => 1),
		4500,
	);
	assert.equal(
		computeAntiBanDelayMs({ ...cfg, enabled: false }, 10, () => 0.5),
		0,
	);
	assert.equal(clampInt("999", 40, 5, 500), 500);
	assert.equal(clampInt("bad", 40, 5, 500), 40);
	assert.equal(pickGreeting("morning", false, 2), "Halo");
	assert.notEqual(
		pickGreeting("morning", true, 0),
		pickGreeting("morning", true, 1),
	);
	assert.equal(pickGreeting("evening", true, 1), "Selamat sore");
});

test("SSRF webhook guard blocks IPv6 loopback, private IPs, and container hostnames", () => {
	assert.equal(isSafeWebhookUrl("http://[::1]:8080/hook"), false);
	assert.equal(isSafeWebhookUrl("http://127.0.0.2/hook"), false);
	assert.equal(isSafeWebhookUrl("http://169.254.1.1/latest"), false);
	assert.equal(isSafeWebhookUrl("http://redis:6379/"), false);
	assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
	assert.equal(isPrivateOrReservedIp("fe80::1"), true);
	assert.equal(isSafeWebhookUrl("https://hooks.example.com/adms"), true);
});

test("Telegram HTML helper escapes markup characters", () => {
	assert.equal(
		escapeTelegramHtml('A & B <a href="x">click</a>'),
		'A &amp; B &lt;a href="x"&gt;click&lt;/a&gt;',
	);
});

test("OpenWA phone formatting, webhook secret, and payload parsing work reliably", () => {
	assert.equal(normalizeWhatsappNumber("0812-3456-7890"), "6281234567890");
	assert.equal(normalizeWhatsappNumber("+62 812 3456 7890"), "6281234567890");
	assert.equal(formatWhatsAppChatId("081234567890"), "6281234567890@c.us");
	assert.equal(
		formatWhatsAppChatId("120363012345678901@g.us"),
		"120363012345678901@g.us",
	);
	assert.equal(verifyOpenWaWebhookSecret("my-secret", "my-secret"), true);
	assert.equal(verifyOpenWaWebhookSecret("my-secret", "wrong"), false);
	const parsed = parseOpenWaIncomingEvent({
		event: "message.received",
		data: {
			from: "6281234567890@c.us",
			body: " /absenku ",
			isGroupMsg: false,
			fromMe: false,
		},
	});
	assert.deepEqual(parsed, {
		from: "6281234567890@c.us",
		chatId: "6281234567890@c.us",
		senderId: "6281234567890@c.us",
		body: "/absenku",
		isGroupMsg: false,
		fromMe: false,
	});
	assert.deepEqual(
		normalizeOpenWaBaseUrl(
			"https://wa.example.com/api/sessions/uuid-1/messages/send-text",
		),
		{ baseUrl: "https://wa.example.com", sessionId: "uuid-1" },
	);
	const raw = '{"event":"message.received"}';
	const sig = `sha256=${createHmac("sha256", "whsec").update(raw).digest("hex")}`;
	assert.equal(verifyOpenWaHmacSignature("whsec", raw, sig), true);
	assert.equal(
		verifyOpenWaHmacSignature("whsec", raw, "sha256=deadbeef"),
		false,
	);
});

test("attendance worker runs checkpointed whatsapp side effect when configured", async () => {
	const calls: string[] = [];
	const checkpoints: string[][] = [];
	await processAttendanceJob(
		{
			sn: "SN-1",
			log: {
				employeeId: 1,
				deviceId: 2,
				timestamp: "2026-08-03T01:02:03.000Z",
				type: "IN",
				status: "PRESENT",
			},
		},
		{
			insert: async () => undefined,
			findEmployee: async () => ({
				name: "Fikri",
				employeeCode: "E1",
				biometricId: "1",
				whatsappPhone: "6281234567890",
				userId: 9,
			}),
			findDevice: async () => ({
				name: "Office",
				webhookUrl: null,
				webhookSecret: null,
			}),
			forward: async () => undefined,
			notify: async () => {
				calls.push("telegram");
			},
			notifyWhatsapp: async (data) => {
				calls.push(`whatsapp:${data.whatsappPhone}`);
			},
			emit: (_event, _data, userId) => {
				calls.push(`socket:${userId}`);
			},
			checkpoint: async (completed) => {
				checkpoints.push([...completed]);
			},
		},
	);
	assert.deepEqual(calls, ["telegram", "whatsapp:6281234567890", "socket:9"]);
	assert.deepEqual(checkpoints, [
		["telegram"],
		["telegram", "whatsapp"],
		["telegram", "whatsapp", "socket"],
	]);
});

test("webhook signature signs timestamp plus body", () => {
	const body = JSON.stringify({ employeeId: 1 });
	const headers = webhookHeaders("123", "hook-secret", body);
	assert.equal(headers["x-adms-timestamp"], "123");
	assert.equal(
		headers["x-adms-signature"],
		`sha256=${createHmac("sha256", "hook-secret").update(`123.${body}`).digest("hex")}`,
	);
});

test("attendance worker persists then broadcasts a normalized event", async () => {
	const calls: string[] = [];
	const emitted: Array<{ event: string; data: unknown }> = [];
	const result = await processAttendanceJob(
		{
			sn: "SN-1",
			log: {
				employeeId: 1,
				deviceId: 2,
				timestamp: "2026-08-03T01:02:03.000Z",
				type: "IN",
				status: "PRESENT",
			},
		},
		{
			insert: async () => {
				calls.push("insert");
			},
			findEmployee: async () => ({
				name: "Fikri",
				employeeCode: "E1",
				biometricId: null,
			}),
			findDevice: async () => ({
				name: "Office",
				webhookUrl: null,
				webhookSecret: null,
			}),
			forward: async () => {
				calls.push("forward");
			},
			notify: async () => {
				calls.push("notify");
			},
			emit: (event, data) => {
				emitted.push({ event, data });
			},
		},
	);
	assert.deepEqual(calls, ["insert", "notify"]);
	assert.equal(result.success, true);
	const payload = emitted[0]?.data as
		| { employeeName: string; employee: { name: string } }
		| undefined;
	assert.equal(emitted[0]?.event, "attendance:new");
	assert.equal(payload?.employeeName, "Fikri");
	assert.equal(payload?.employee.name, "Fikri");
});

test("attendance worker skips effects already persisted with a duplicate log", async () => {
	const calls: string[] = [];
	await processAttendanceJob(
		{
			sn: "SN-1",
			log: {
				employeeId: 1,
				deviceId: null,
				timestamp: "2026-08-03T01:02:03.000Z",
				type: "IN",
				status: "PRESENT",
			},
		},
		{
			insert: async () => ({ completedEffects: ["telegram", "socket"] }),
			findEmployee: async () => undefined,
			findDevice: async () => undefined,
			forward: async () => {
				calls.push("webhook");
			},
			notify: async () => {
				calls.push("telegram");
			},
			emit: () => calls.push("socket"),
		},
	);
	assert.deepEqual(calls, []);
});

test("attendance worker retries failed side effects without replaying completed ones", async () => {
	const calls: string[] = [];
	let failTelegram = true;
	const job = {
		sn: "SN-1",
		log: {
			employeeId: 1,
			deviceId: 2,
			timestamp: "2026-08-03T01:02:03.000Z",
			type: "IN" as const,
			status: "PRESENT" as const,
		},
	};
	const checkpointed: string[][] = [];
	const deps = {
		insert: async () => undefined,
		findEmployee: async () => ({
			name: "Fikri",
			employeeCode: "E1",
			biometricId: null,
		}),
		findDevice: async () => ({
			name: "Office",
			webhookUrl: "https://example.test",
			webhookSecret: null,
		}),
		forward: async () => {
			calls.push("webhook");
		},
		notify: async () => {
			calls.push("telegram");
			if (failTelegram) throw new Error("telegram down");
		},
		emit: () => {
			calls.push("socket");
		},
		checkpoint: async (completed: string[]) => {
			checkpointed.push([...completed]);
		},
	};
	await assert.rejects(() => processAttendanceJob(job, deps), /telegram down/);
	assert.deepEqual(checkpointed, [["webhook:0"]]);
	failTelegram = false;
	await processAttendanceJob(
		{ ...job, completedEffects: checkpointed.at(-1) },
		deps,
	);
	assert.deepEqual(calls, ["webhook", "telegram", "telegram", "socket"]);
});

test("webhook payload preserves the ADMS compatibility shape", () => {
	assert.deepEqual(
		formatWebhookPayload(
			"SN-1",
			{
				employeeId: 1,
				deviceId: null,
				timestamp: new Date("2026-08-03T01:02:03.000Z"),
				type: "OUT",
				status: "EARLY_OUT",
			},
			{ biometricId: "7", employeeCode: "E1" },
		),
		{
			sn: "SN-1",
			timestamp: "2026-08-03 01:02:03",
			user_id: "7",
			verify: 1,
			status: 1,
			workcode: 0,
		},
	);
});

const shiftPagi: ShiftRule = {
	id: 1,
	name: "Shift Pagi",
	startTime: "07:00",
	endTime: "14:00",
	toleranceMinutes: 15,
	earlyOutTolerance: 15,
	minInTime: "05:00",
	maxLateTime: "10:00",
	minOutTime: "10:01",
	maxOutTime: "16:00",
	workDays: [1, 2, 3, 4, 5],
	effectiveFrom: null,
	effectiveTo: null,
	isActive: true,
};

const shiftSiang: ShiftRule = {
	id: 2,
	name: "Shift Siang",
	startTime: "14:00",
	endTime: "21:00",
	toleranceMinutes: 15,
	earlyOutTolerance: 15,
	minInTime: "12:00",
	maxLateTime: "16:00",
	minOutTime: "18:00",
	maxOutTime: "23:00",
	workDays: [1, 2, 3, 4, 5],
	effectiveFrom: null,
	effectiveTo: null,
	isActive: true,
};

const wibAt = (date: string, hhmm: string) =>
	new Date(`${date}T${hhmm}:00+07:00`);

test("wibTimeStr produces colon-separated HH:mm compatible with quiet hours", () => {
	const lateNight = wibAt("2026-04-06", "22:15");
	const hhmm = wibTimeStr(lateNight);
	assert.equal(hhmm, "22:15");
	assert.equal(isWithinQuietHours(hhmm, "21:30", "05:30"), true);
	assert.equal(wibTimeStr(wibAt("2026-04-06", "00:05")), "00:05");
});

test("OpenWA normalizes JIDs with device suffix, LID chats, Baileys payloads, and month/year args", () => {
	assert.equal(
		normalizeWhatsappNumber("6281234567890:12@s.whatsapp.net"),
		"6281234567890",
	);
	assert.equal(formatWhatsAppChatId("123456789@lid"), "123456789@lid");
	const baileysPayload = {
		event: "messages.upsert",
		data: {
			key: {
				id: "MSG-99",
				remoteJid: "6281234567890@s.whatsapp.net",
				fromMe: false,
			},
			message: {
				extendedTextMessage: { text: "/laporan 11/2026" },
			},
		},
	};
	assert.equal(extractOpenWaMessageId(baileysPayload), "MSG-99");
	assert.deepEqual(parseOpenWaIncomingEvent(baileysPayload), {
		from: "6281234567890@s.whatsapp.net",
		chatId: "6281234567890@s.whatsapp.net",
		senderId: "6281234567890@s.whatsapp.net",
		body: "/laporan 11/2026",
		isGroupMsg: false,
		fromMe: false,
	});
	assert.deepEqual(parseMonthYearArgs(["11/2026"]), { month: 11, year: 2026 });
	assert.deepEqual(parseMonthYearArgs(["2026-04"]), { month: 4, year: 2026 });
	assert.deepEqual(parseMonthYearArgs(["9", "2026"]), { month: 9, year: 2026 });
	assert.equal(
		resolveWorkerOpenWaWebhookUrl("https://absensi.example.com"),
		"https://absensi.example.com/api/webhooks/openwa",
	);
	assert.equal(
		resolveWorkerOpenWaWebhookUrl("http://absensi:8888/webhooks/openwa"),
		"http://absensi:8888/webhooks/openwa",
	);
});

test("shift-aware WA reminder windows trigger per shift schedule instead of single global time", () => {
	// Shift Pagi 07:00-14:00 (tol 15m, maxOut 16:00) with global 08:00 / 16:30
	assert.deepEqual(computeShiftClockInReminderWindow(shiftPagi, "08:00"), {
		triggerMinutes: 8 * 60,
		cutoffMinutes: 14 * 60,
	});
	assert.deepEqual(computeShiftClockOutReminderWindow(shiftPagi, "16:30"), {
		triggerMinutes: 14 * 60 + 15,
		cutoffMinutes: 16 * 60,
	});

	// Shift Siang 14:00-21:00 (tol 15m, maxOut 23:00) must NOT fire at 08:00 or 16:30
	assert.deepEqual(computeShiftClockInReminderWindow(shiftSiang, "08:00"), {
		triggerMinutes: 14 * 60 + 15,
		cutoffMinutes: 21 * 60,
	});
	assert.deepEqual(computeShiftClockOutReminderWindow(shiftSiang, "16:30"), {
		triggerMinutes: 21 * 60 + 15,
		cutoffMinutes: 23 * 60,
	});
});

test("evaluateScanForAlert aligns real-time WA check-in/out alerts with shift schedule and laporan", () => {
	// Afternoon checkout where fingerprint machine sent rawType = "IN"
	const checkout = evaluateScanForAlert({
		scanTimestamp: wibAt("2026-04-06", "14:05"),
		rawType: "IN",
		rawStatus: "ABSENT",
		dayLogs: [
			{ id: 1, timestamp: wibAt("2026-04-06", "07:05"), type: "IN" },
			{ id: 2, timestamp: wibAt("2026-04-06", "14:05"), type: "IN" },
		],
		candidateShifts: [shiftPagi],
		holidayName: null,
	});
	assert.equal(checkout.effectiveType, "OUT");
	assert.equal(checkout.statusCode, "PRESENT");
	assert.equal(checkout.shiftName, "Shift Pagi");

	// Late check-in: 07:25 with 07:00 start + 15m tolerance = 10 min late
	const lateIn = evaluateScanForAlert({
		scanTimestamp: wibAt("2026-04-06", "07:25"),
		rawType: "IN",
		rawStatus: "LATE",
		dayLogs: [{ id: 3, timestamp: wibAt("2026-04-06", "07:25"), type: "IN" }],
		candidateShifts: [shiftPagi],
		holidayName: null,
	});
	assert.equal(lateIn.effectiveType, "IN");
	assert.equal(lateIn.statusCode, "LATE");
	assert.equal(lateIn.lateMinutes, 10);

	// Early check-out: 13:30 with 14:00 end - 15m tolerance = 15 min early
	const earlyOut = evaluateScanForAlert({
		scanTimestamp: wibAt("2026-04-06", "13:30"),
		rawType: "IN",
		rawStatus: "ABSENT",
		dayLogs: [
			{ id: 4, timestamp: wibAt("2026-04-06", "07:00"), type: "IN" },
			{ id: 5, timestamp: wibAt("2026-04-06", "13:30"), type: "IN" },
		],
		candidateShifts: [shiftPagi],
		holidayName: null,
	});
	assert.equal(earlyOut.effectiveType, "OUT");
	assert.equal(earlyOut.statusCode, "EARLY_OUT");
	assert.equal(earlyOut.earlyOutMinutes, 15);

	// Out-of-window scan is never labeled "Tepat Waktu"
	const outOfWindow = evaluateScanForAlert({
		scanTimestamp: wibAt("2026-04-06", "04:30"),
		rawType: "IN",
		rawStatus: "ABSENT",
		dayLogs: [],
		candidateShifts: [shiftPagi],
		holidayName: null,
	});
	assert.equal(outOfWindow.statusCode, "OUT_OF_WINDOW");

	// Holiday scan
	const holidayScan = evaluateScanForAlert({
		scanTimestamp: wibAt("2026-04-06", "08:00"),
		rawType: "IN",
		rawStatus: "PRESENT",
		dayLogs: [],
		candidateShifts: [shiftPagi],
		holidayName: "Hari Libur Nasional",
	});
	assert.equal(holidayScan.statusCode, "HOLIDAY");
});

test("buildDailyReportSummary aligns WA dashboard and auto-report with shift schedule, leaves, and holidays", () => {
	const summary = buildDailyReportSummary({
		dateStr: "2026-04-06", // Monday
		holidayName: null,
		employees: [
			{ id: 1, shiftIds: [1] }, // On time IN + OUT (machine sent both IN)
			{ id: 2, shiftIds: [1] }, // Late IN, missing OUT
			{ id: 3, shiftIds: [1] }, // Approved leave
			{ id: 4, shiftIds: [1] }, // Absent
			{ id: 5, shiftIds: [] }, // Off schedule
		],
		assignments: [],
		allShifts: [shiftPagi],
		todayLogs: [
			{
				id: 1,
				employeeId: 1,
				timestamp: wibAt("2026-04-06", "07:05"),
				type: "IN",
			},
			{
				id: 2,
				employeeId: 1,
				timestamp: wibAt("2026-04-06", "14:05"),
				type: "IN",
			},
			{
				id: 3,
				employeeId: 2,
				timestamp: wibAt("2026-04-06", "07:30"),
				type: "IN",
			},
		],
		approvedLeaves: [
			{
				employeeId: 3,
				type: "ANNUAL",
				startDate: "2026-04-06",
				endDate: "2026-04-06",
				status: "APPROVED",
			},
		],
	});
	assert.equal(summary.scheduled, 4);
	assert.equal(summary.offSchedule, 1);
	assert.equal(summary.present, 2);
	assert.equal(summary.onTime, 1);
	assert.equal(summary.late, 1);
	assert.equal(summary.missingClockOut, 1);
	assert.equal(summary.leave, 1);
	assert.equal(summary.absent, 1);

	const holidaySummary = buildDailyReportSummary({
		dateStr: "2026-04-06",
		holidayName: "Cuti Bersama",
		employees: [{ id: 1, shiftIds: [1] }],
		assignments: [],
		allShifts: [shiftPagi],
		todayLogs: [],
		approvedLeaves: [],
	});
	assert.equal(holidaySummary.scheduled, 0);
	assert.equal(holidaySummary.absent, 0);
});

test("buildEmployeeMonthlyRecap matches Laporan calculations and penalty breakdown", () => {
	// April 2026: Mon Apr 6 (late + early out), Tue Apr 7 (1x scan = missed),
	// Wed Apr 8 (approved leave), Thu Apr 9 (absent), Fri Apr 10 (today: 1x scan excluded from missed)
	const recap = buildEmployeeMonthlyRecap({
		employeeId: 1,
		employeeShiftIds: [1],
		assignments: [],
		allShifts: [shiftPagi],
		logs: [
			{ id: 1, timestamp: wibAt("2026-04-06", "07:25"), type: "IN" }, // 10m late
			{ id: 2, timestamp: wibAt("2026-04-06", "13:35"), type: "IN" }, // 10m early out (raw IN!)
			{ id: 3, timestamp: wibAt("2026-04-07", "07:05"), type: "IN" }, // finalized single scan -> missed=1
			{ id: 4, timestamp: wibAt("2026-04-10", "07:05"), type: "IN" }, // today single scan -> excluded from missed
		],
		holidays: new Set(["2026-04-03"]),
		approvedLeaves: [
			{
				employeeId: 1,
				type: "ANNUAL",
				startDate: "2026-04-08",
				endDate: "2026-04-08",
				status: "APPROVED",
			},
		],
		year: 2026,
		month: 4,
		todayStr: "2026-04-10",
	});

	assert.equal(recap.totalPresent, 3);
	assert.equal(recap.totalLate, 1);
	assert.equal(recap.totalLateMinutesSum, 10);
	assert.equal(recap.totalEarlyOut, 1);
	assert.equal(recap.totalEarlyOutMinutesSum, 10);
	assert.equal(recap.totalLeave, 1);
	// Apr 1, 2 (Apr 3 holiday), Apr 9 = 3 absent finalized workdays
	assert.equal(recap.totalAbsent, 3);
	assert.equal(recap.penalty.missed, 1);
	assert.equal(recap.penalty.penaltyPunch, 0);
	assert.equal(recap.penalty.total, 4); // 3 absent + 1 leave
});
