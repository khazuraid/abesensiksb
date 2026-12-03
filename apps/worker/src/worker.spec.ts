import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import jwt from "jsonwebtoken";
import { workerCronSchedules } from "./cron.js";
import {
	clampInt,
	computeAntiBanDelayMs,
	computeTypingDurationMs,
	formatWhatsAppChatId,
	isWithinQuietHours,
	normalizeOpenWaBaseUrl,
	normalizeWhatsappNumber,
	parseOpenWaIncomingEvent,
	pickGreeting,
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
