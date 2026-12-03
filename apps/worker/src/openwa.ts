import { createHmac, timingSafeEqual } from "node:crypto";
import * as schema from "@adms/database";
import { and, between, eq, gte, inArray, lte, sql } from "drizzle-orm";
import {
	buildDailyReportSummary,
	buildEmployeeMonthlyRecap,
	evaluateRecapDay,
	evaluateScanForAlert,
	formatIndonesianStatus,
	formatWorkDaysId,
	getCandidateShiftsForDate,
	selectBestShiftForDay,
	wibDateStr,
	wibDayRange,
	wibMonthRange,
	wibTimeStr,
} from "./attendance-rules.js";

type Db = typeof schema.db;
type Logger = Pick<Console, "error" | "info" | "warn">;

export interface OpenWaAntiBanConfig {
	enabled: boolean;
	minDelaySec: number;
	maxDelaySec: number;
	maxPerHour: number;
	maxPerDay: number;
	batchSize: number;
	batchPauseSec: number;
	recipientCooldownSec: number;
	quietStart: string;
	quietEnd: string;
	checkNumberBeforeSend: boolean;
	simulateTyping: boolean;
	messageVariation: boolean;
}

export interface OpenWaSettings {
	enabled: boolean;
	apiUrl: string;
	sessionId: string;
	apiKey: string;
	webhookSecret: string;
	webhookUrl: string;
	groupId: string;
	notifyAttendanceGroup: boolean;
	notifyAttendanceEmployee: boolean;
	notifyDeviceOffline: boolean;
	notifyDailyReport: boolean;
	notifyLeave: boolean;
	notifyMissingClockIn: boolean;
	reminderTime: string;
	notifyMissingClockOut: boolean;
	clockOutReminderTime: string;
	antiBan: OpenWaAntiBanConfig;
}

export interface OpenWaIncomingMessage {
	from: string;
	chatId: string;
	senderId: string;
	body: string;
	isGroupMsg: boolean;
	fromMe: boolean;
}

const OPENWA_SETTING_KEYS = [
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
] as const;

export function clampInt(
	raw: string | undefined,
	fallback: number,
	min: number,
	max: number,
): number {
	const parsed = Number.parseInt((raw ?? "").trim(), 10);
	if (!Number.isFinite(parsed)) return fallback;
	return Math.min(max, Math.max(min, parsed));
}

export function computeAntiBanDelayMs(
	cfg: OpenWaAntiBanConfig,
	sentCountInRun: number,
	randomFn: () => number = Math.random,
): number {
	if (!cfg.enabled) return 0;
	const minMs = Math.max(0, cfg.minDelaySec) * 1000;
	const maxMs = Math.max(minMs, cfg.maxDelaySec * 1000);
	const jitter = Math.floor(randomFn() * (maxMs - minMs + 1));
	const base = minMs + jitter;
	if (
		cfg.batchSize > 0 &&
		sentCountInRun > 0 &&
		sentCountInRun % cfg.batchSize === 0
	) {
		return base + Math.max(0, cfg.batchPauseSec) * 1000;
	}
	return base;
}

const MORNING_GREETINGS = [
	"Halo",
	"Selamat pagi",
	"Permisi",
	"Pengingat untuk",
] as const;

const EVENING_GREETINGS = [
	"Halo",
	"Selamat sore",
	"Permisi",
	"Pengingat untuk",
] as const;

export function isWithinQuietHours(
	currentHhmm: string,
	quietStart: string,
	quietEnd: string,
): boolean {
	if (
		!/^\d{2}:\d{2}$/.test(currentHhmm) ||
		!/^\d{2}:\d{2}$/.test(quietStart) ||
		!/^\d{2}:\d{2}$/.test(quietEnd) ||
		quietStart === quietEnd
	) {
		return false;
	}
	if (quietStart < quietEnd) {
		return currentHhmm >= quietStart && currentHhmm < quietEnd;
	}
	// Overnight window e.g. 21:30 -> 05:30
	return currentHhmm >= quietStart || currentHhmm < quietEnd;
}

export function computeTypingDurationMs(
	contentLength: number,
	randomFn: () => number = Math.random,
): number {
	const proportional = Math.min(3500, Math.max(1200, contentLength * 25));
	const jitter = Math.floor(randomFn() * 1000);
	return Math.min(4500, proportional + jitter);
}

export function pickGreeting(
	period: "morning" | "evening",
	useVariation: boolean,
	seed: number,
): string {
	const list = period === "morning" ? MORNING_GREETINGS : EVENING_GREETINGS;
	if (!useVariation) return list[0];
	return list[Math.abs(seed) % list.length] ?? list[0];
}

export function normalizeWhatsappNumber(raw: string): string {
	const cleaned = raw
		.trim()
		.replace(/@[a-z.]+$/i, "")
		.replace(/:.*$/, "");
	const digits = cleaned.replace(/\D+/g, "");
	if (!digits) return "";
	if (digits.startsWith("0")) return `62${digits.slice(1)}`;
	if (digits.startsWith("8")) return `62${digits}`;
	return digits;
}

export function formatWhatsAppChatId(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (
		trimmed.endsWith("@g.us") ||
		trimmed.endsWith("@c.us") ||
		trimmed.endsWith("@lid")
	) {
		return trimmed;
	}
	const digits = normalizeWhatsappNumber(trimmed);
	return digits ? `${digits}@c.us` : "";
}

export function resolveWorkerOpenWaWebhookUrl(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			return "";
		}
		const cleanPath = parsed.pathname.replace(/\/+$/, "");
		if (!cleanPath || cleanPath === "/") {
			return `${parsed.origin}/api/webhooks/openwa`;
		}
		return `${parsed.origin}${cleanPath}${parsed.search}`;
	} catch {
		return "";
	}
}

export function normalizeOpenWaBaseUrl(
	rawUrl: string,
	configuredSessionId = "",
): { baseUrl: string; sessionId: string } {
	const trimmed = rawUrl.trim().replace(/\/+$/, "");
	if (!trimmed) return { baseUrl: "", sessionId: configuredSessionId.trim() };
	try {
		const parsed = new URL(trimmed);
		const sessionMatch = parsed.pathname.match(/\/api\/sessions\/([^/]+)/i);
		const extracted = sessionMatch?.[1]
			? decodeURIComponent(sessionMatch[1])
			: "";
		const cleanPath = parsed.pathname
			.replace(/\/api\/sessions\/.*$/i, "")
			.replace(/\/api\/?$/i, "")
			.replace(/\/+$/, "");
		return {
			baseUrl: `${parsed.origin}${cleanPath}`,
			sessionId: configuredSessionId.trim() || extracted,
		};
	} catch {
		return { baseUrl: trimmed, sessionId: configuredSessionId.trim() };
	}
}

export function verifyOpenWaWebhookSecret(
	expected: string,
	provided: string | undefined,
): boolean {
	if (!expected || !provided) return false;
	const a = Buffer.from(expected, "utf8");
	const b = Buffer.from(provided, "utf8");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

export function verifyOpenWaHmacSignature(
	secret: string,
	rawBody: string | Buffer,
	signatureHeader: string | undefined,
): boolean {
	if (!secret || !signatureHeader) return false;
	const expectedHex = createHmac("sha256", secret)
		.update(rawBody)
		.digest("hex");
	const cleaned = signatureHeader.trim().replace(/^sha256=/i, "");
	const a = Buffer.from(expectedHex, "utf8");
	const b = Buffer.from(cleaned.toLowerCase(), "utf8");
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

const INCOMING_MESSAGE_EVENTS = new Set([
	"message.received",
	"message",
	"message.any",
	"messages.upsert",
	"onMessage",
	"onAnyMessage",
]);

function extractMessageObject(
	payload: unknown,
): Record<string, unknown> | null {
	if (!payload || typeof payload !== "object") return null;
	const root = payload as Record<string, unknown>;
	if (root.data && typeof root.data === "object") {
		const data = root.data as Record<string, unknown>;
		if (data.message && typeof data.message === "object") {
			const nested = data.message as Record<string, unknown>;
			if (
				typeof nested.from === "string" ||
				typeof nested.chatId === "string" ||
				typeof nested.body === "string" ||
				typeof nested.text === "string"
			) {
				return { ...data, ...nested };
			}
		}
		return data;
	}
	if (root.payload && typeof root.payload === "object") {
		return root.payload as Record<string, unknown>;
	}
	return root;
}

export function extractOpenWaMessageId(payload: unknown): string | null {
	const data = extractMessageObject(payload);
	if (!data) return null;
	const keyObj =
		data.key && typeof data.key === "object"
			? (data.key as Record<string, unknown>)
			: null;
	const id =
		(typeof data.messageId === "string" && data.messageId) ||
		(typeof data.id === "string" && data.id) ||
		(typeof keyObj?.id === "string" && keyObj.id) ||
		"";
	return id.trim() || null;
}

export function parseOpenWaIncomingEvent(
	payload: unknown,
): OpenWaIncomingMessage | null {
	if (!payload || typeof payload !== "object") return null;
	const root = payload as Record<string, unknown>;
	const event =
		typeof root.event === "string" ? root.event : "message.received";
	if (!INCOMING_MESSAGE_EVENTS.has(event)) {
		return null;
	}
	const data = extractMessageObject(payload);
	if (!data) return null;

	const msgObj =
		data.message && typeof data.message === "object"
			? (data.message as Record<string, unknown>)
			: null;
	const extTextObj =
		msgObj?.extendedTextMessage &&
		typeof msgObj.extendedTextMessage === "object"
			? (msgObj.extendedTextMessage as Record<string, unknown>)
			: null;
	const body =
		(typeof data.body === "string" && data.body) ||
		(typeof data.text === "string" && data.text) ||
		(typeof data.content === "string" && data.content) ||
		(typeof data.caption === "string" && data.caption) ||
		(typeof data.conversation === "string" && data.conversation) ||
		(typeof msgObj?.conversation === "string" && msgObj.conversation) ||
		(typeof extTextObj?.text === "string" && extTextObj.text) ||
		"";

	const keyObj =
		data.key && typeof data.key === "object"
			? (data.key as Record<string, unknown>)
			: null;
	const from =
		(typeof data.from === "string" && data.from) ||
		(typeof keyObj?.remoteJid === "string" && keyObj.remoteJid) ||
		"";
	const chatId =
		(typeof data.chatId === "string" && data.chatId) ||
		(typeof data.remoteJid === "string" && data.remoteJid) ||
		from;
	const senderObj =
		data.sender && typeof data.sender === "object"
			? (data.sender as Record<string, unknown>)
			: null;
	const senderId =
		(typeof senderObj?.id === "string" ? senderObj.id : "") ||
		(typeof senderObj?.phone === "string" ? senderObj.phone : "") ||
		(typeof data.senderPhone === "string" ? data.senderPhone : "") ||
		(typeof data.author === "string" ? data.author : "") ||
		(typeof data.participant === "string" ? data.participant : "") ||
		(typeof keyObj?.participant === "string" ? keyObj.participant : "") ||
		from;
	const isGroupMsg =
		Boolean(data.isGroupMsg) ||
		Boolean(data.isGroup) ||
		chatId.endsWith("@g.us") ||
		from.endsWith("@g.us");
	const fromMe =
		Boolean(data.fromMe) || Boolean(data.isFromMe) || Boolean(keyObj?.fromMe);
	if (!chatId || !body.trim()) return null;
	return { from, chatId, senderId, body: body.trim(), isGroupMsg, fromMe };
}

const MONTH_NAMES_ID = [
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
] as const;

export function parseMonthYearArgs(
	args: string[],
	now = new Date(),
): { month: number; year: number } {
	const todayParts = wibDateStr(now).split("-").map(Number);
	const defaultYear = todayParts[0] ?? 2026;
	const defaultMonth = todayParts[1] ?? 1;
	if (!args.length) return { month: defaultMonth, year: defaultYear };

	const joined = args.join(" ").trim();
	const slashMatch = joined.match(/^(\d{1,2})[-/](\d{4})$/);
	if (slashMatch) {
		const m = Number(slashMatch[1]);
		const y = Number(slashMatch[2]);
		if (m >= 1 && m <= 12 && y >= 2020 && y <= 2100) {
			return { month: m, year: y };
		}
	}
	const isoMatch = joined.match(/^(\d{4})[-/](\d{1,2})$/);
	if (isoMatch) {
		const y = Number(isoMatch[1]);
		const m = Number(isoMatch[2]);
		if (m >= 1 && m <= 12 && y >= 2020 && y <= 2100) {
			return { month: m, year: y };
		}
	}
	const m = Number(args[0]);
	const y = args[1] ? Number(args[1]) : defaultYear;
	if (
		Number.isInteger(m) &&
		m >= 1 &&
		m <= 12 &&
		Number.isInteger(y) &&
		y >= 2020 &&
		y <= 2100
	) {
		return { month: m, year: y };
	}
	return { month: defaultMonth, year: defaultYear };
}

export class OpenWaClient {
	private config: OpenWaSettings = {
		enabled: false,
		apiUrl: "",
		sessionId: "",
		apiKey: "",
		webhookSecret: "",
		webhookUrl: "",
		groupId: "",
		notifyAttendanceGroup: true,
		notifyAttendanceEmployee: true,
		notifyDeviceOffline: true,
		notifyDailyReport: true,
		notifyLeave: true,
		notifyMissingClockIn: true,
		reminderTime: "08:00",
		notifyMissingClockOut: true,
		clockOutReminderTime: "16:30",
		antiBan: {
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
		},
	};
	private lastRefresh = 0;
	private resolvedGatewayMode: "gateway" | "legacy" | null = null;
	private autoSessionId = "";
	private lastSessionLookup = 0;
	private lastWebhookSyncSignature = "";
	private gatewayPresenceSupported = true;
	private sendChain: Promise<unknown> = Promise.resolve();
	private hourlySentTimestamps: number[] = [];
	private dailySentTimestamps: number[] = [];
	private batchCounter = 0;
	private consecutiveErrors = 0;
	private circuitOpenUntil = 0;
	private invalidTargets = new Map<string, number>();
	private verifiedTargets = new Map<string, number>();
	private lastSentPerRecipient = new Map<string, number>();
	private processedWebhookIds = new Map<string, number>();

	constructor(
		private db: Db,
		private logger: Logger = console,
	) {}

	async refreshSettings(force = false): Promise<OpenWaSettings> {
		const now = Date.now();
		if (!force && now - this.lastRefresh < 30_000) return this.config;
		this.lastRefresh = now;
		let rows: { key: string; value: string | null }[] = [];
		try {
			rows = await this.db
				.select({ key: schema.settings.key, value: schema.settings.value })
				.from(schema.settings)
				.where(inArray(schema.settings.key, [...OPENWA_SETTING_KEYS]));
		} catch (error) {
			this.logger.warn(
				`OpenWA settings unavailable: ${(error as Error).message}`,
			);
		}
		const map = Object.fromEntries(rows.map((r) => [r.key, r.value ?? ""]));
		const rawApiUrl = (
			map.OPENWA_API_URL ||
			process.env.OPENWA_API_URL ||
			""
		).trim();
		const rawSessionId = (
			map.OPENWA_SESSION_ID ||
			process.env.OPENWA_SESSION_ID ||
			""
		).trim();
		const { baseUrl: apiUrl, sessionId } = normalizeOpenWaBaseUrl(
			rawApiUrl,
			rawSessionId,
		);
		if (apiUrl !== this.config.apiUrl || sessionId !== this.config.sessionId) {
			this.resolvedGatewayMode = null;
			this.autoSessionId = "";
			this.lastSessionLookup = 0;
			this.gatewayPresenceSupported = true;
		}
		const enabledRaw = map.OPENWA_ENABLED || process.env.OPENWA_ENABLED || "";
		const enabled =
			enabledRaw === "true" || (enabledRaw === "" && Boolean(apiUrl));
		const rawReminder = (
			map.OPENWA_REMINDER_TIME ||
			process.env.OPENWA_REMINDER_TIME ||
			"08:00"
		).trim();
		const reminderTime = /^\d{2}:\d{2}$/.test(rawReminder)
			? rawReminder
			: "08:00";
		const rawClockOutReminder = (
			map.OPENWA_CLOCKOUT_REMINDER_TIME ||
			process.env.OPENWA_CLOCKOUT_REMINDER_TIME ||
			"16:30"
		).trim();
		const clockOutReminderTime = /^\d{2}:\d{2}$/.test(rawClockOutReminder)
			? rawClockOutReminder
			: "16:30";

		const minDelaySec = clampInt(map.OPENWA_ANTIBAN_MIN_DELAY_SEC, 4, 1, 120);
		const maxDelaySec = Math.max(
			minDelaySec,
			clampInt(map.OPENWA_ANTIBAN_MAX_DELAY_SEC, 12, 1, 300),
		);

		this.config = {
			enabled: enabled && Boolean(apiUrl),
			apiUrl,
			sessionId,
			apiKey: (map.OPENWA_API_KEY || process.env.OPENWA_API_KEY || "").trim(),
			webhookSecret: (
				map.OPENWA_WEBHOOK_SECRET ||
				process.env.OPENWA_WEBHOOK_SECRET ||
				""
			).trim(),
			webhookUrl: resolveWorkerOpenWaWebhookUrl(
				map.OPENWA_WEBHOOK_URL ||
					process.env.OPENWA_WEBHOOK_URL ||
					process.env.WEB_PUBLIC_URL ||
					process.env.NEXT_PUBLIC_APP_URL ||
					"",
			),
			groupId: (
				map.OPENWA_GROUP_ID ||
				process.env.OPENWA_GROUP_ID ||
				""
			).trim(),
			notifyAttendanceGroup: map.OPENWA_NOTIFY_ATTENDANCE_GROUP !== "false",
			notifyAttendanceEmployee:
				map.OPENWA_NOTIFY_ATTENDANCE_EMPLOYEE !== "false",
			notifyDeviceOffline: map.OPENWA_NOTIFY_DEVICE_OFFLINE !== "false",
			notifyDailyReport: map.OPENWA_NOTIFY_DAILY_REPORT !== "false",
			notifyLeave: map.OPENWA_NOTIFY_LEAVE !== "false",
			notifyMissingClockIn: map.OPENWA_NOTIFY_MISSING_CLOCKIN !== "false",
			reminderTime,
			notifyMissingClockOut: map.OPENWA_NOTIFY_MISSING_CLOCKOUT !== "false",
			clockOutReminderTime,
			antiBan: {
				enabled: map.OPENWA_ANTIBAN_ENABLED !== "false",
				minDelaySec,
				maxDelaySec,
				maxPerHour: clampInt(map.OPENWA_ANTIBAN_MAX_PER_HOUR, 40, 5, 500),
				maxPerDay: clampInt(map.OPENWA_ANTIBAN_MAX_PER_DAY, 200, 10, 5000),
				batchSize: clampInt(map.OPENWA_ANTIBAN_BATCH_SIZE, 10, 1, 100),
				batchPauseSec: clampInt(map.OPENWA_ANTIBAN_BATCH_PAUSE_SEC, 60, 0, 600),
				recipientCooldownSec: clampInt(
					map.OPENWA_ANTIBAN_RECIPIENT_COOLDOWN_SEC,
					30,
					0,
					3600,
				),
				quietStart: /^\d{2}:\d{2}$/.test(
					(map.OPENWA_ANTIBAN_QUIET_START ?? "").trim(),
				)
					? (map.OPENWA_ANTIBAN_QUIET_START ?? "").trim()
					: "21:30",
				quietEnd: /^\d{2}:\d{2}$/.test(
					(map.OPENWA_ANTIBAN_QUIET_END ?? "").trim(),
				)
					? (map.OPENWA_ANTIBAN_QUIET_END ?? "").trim()
					: "05:30",
				checkNumberBeforeSend: map.OPENWA_ANTIBAN_CHECK_NUMBER !== "false",
				simulateTyping: map.OPENWA_ANTIBAN_TYPING !== "false",
				messageVariation: map.OPENWA_ANTIBAN_VARIATION !== "false",
			},
		};
		return this.config;
	}

	async ensureWebhookRegistered(force = false): Promise<boolean> {
		const cfg = await this.refreshSettings(force);
		if (!cfg.enabled || !cfg.apiUrl || !cfg.webhookUrl) return false;
		const transport = await this.resolveTransport(cfg);
		if (transport.mode !== "gateway" || !transport.sessionId) return false;

		const signature = `${cfg.apiUrl}|${transport.sessionId}|${cfg.webhookUrl}|${cfg.webhookSecret}`;
		if (!force && this.lastWebhookSyncSignature === signature) return true;

		const baseEndpoint = `${cfg.apiUrl}/api/sessions/${encodeURIComponent(transport.sessionId)}/webhooks`;
		try {
			const listRes = await fetch(baseEndpoint, {
				method: "GET",
				headers: this.buildHeaders(cfg, false),
				signal: AbortSignal.timeout(10_000),
			});
			if (listRes.status === 404 || !listRes.ok) return false;
			const listJson = (await listRes.json().catch(() => null)) as unknown;
			const rawList = Array.isArray(listJson)
				? listJson
				: listJson && typeof listJson === "object"
					? Array.isArray((listJson as { data?: unknown }).data)
						? (listJson as { data: unknown[] }).data
						: Array.isArray((listJson as { webhooks?: unknown }).webhooks)
							? (listJson as { webhooks: unknown[] }).webhooks
							: []
					: [];
			const webhooks = rawList
				.filter((item): item is Record<string, unknown> =>
					Boolean(item && typeof item === "object"),
				)
				.map((row) => ({
					id:
						(typeof row.id === "string" && row.id) ||
						(typeof row.webhookId === "string" && row.webhookId) ||
						"",
					url: typeof row.url === "string" ? row.url.trim() : "",
					active: row.isActive !== false && row.active !== false,
				}))
				.filter((w) => Boolean(w.id && w.url));

			const norm = (u: string) => u.trim().replace(/\/+$/, "");
			const existing = webhooks.find(
				(w) => norm(w.url) === norm(cfg.webhookUrl),
			);
			const payload = {
				url: cfg.webhookUrl,
				events: ["message.received"],
				...(cfg.webhookSecret ? { secret: cfg.webhookSecret } : {}),
			};

			if (existing) {
				if (existing.active && !force && !cfg.webhookSecret) {
					this.lastWebhookSyncSignature = signature;
					return true;
				}
				const updateUrl = `${baseEndpoint}/${encodeURIComponent(existing.id)}`;
				let res = await fetch(updateUrl, {
					method: "PUT",
					headers: this.buildHeaders(cfg, true),
					body: JSON.stringify(payload),
					signal: AbortSignal.timeout(10_000),
				});
				if (res.status === 404 || res.status === 405) {
					res = await fetch(updateUrl, {
						method: "PATCH",
						headers: this.buildHeaders(cfg, true),
						body: JSON.stringify(payload),
						signal: AbortSignal.timeout(10_000),
					});
				}
				if (res.ok) {
					this.lastWebhookSyncSignature = signature;
					this.logger.info(
						`OpenWA webhook auto-synced (updated): ${cfg.webhookUrl}`,
					);
					return true;
				}
				return false;
			}

			const createRes = await fetch(baseEndpoint, {
				method: "POST",
				headers: this.buildHeaders(cfg, true),
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(10_000),
			});
			if (createRes.ok) {
				this.lastWebhookSyncSignature = signature;
				this.logger.info(`OpenWA webhook auto-registered: ${cfg.webhookUrl}`);
				return true;
			}
			return false;
		} catch (error) {
			this.logger.warn(
				`OpenWA auto webhook sync skipped: ${(error as Error).message}`,
			);
			return false;
		}
	}

	getSettings(): OpenWaSettings {
		return this.config;
	}

	private async sleep(ms: number) {
		if (ms <= 0) return;
		await new Promise((resolve) => setTimeout(resolve, ms));
	}

	private pruneQuotaWindows(now = Date.now()) {
		const hourCutoff = now - 3_600_000;
		const dayCutoff = now - 86_400_000;
		this.hourlySentTimestamps = this.hourlySentTimestamps.filter(
			(ts) => ts > hourCutoff,
		);
		this.dailySentTimestamps = this.dailySentTimestamps.filter(
			(ts) => ts > dayCutoff,
		);
	}

	private isTargetCachedInvalid(chatId: string): boolean {
		const expiry = this.invalidTargets.get(chatId);
		if (!expiry) return false;
		if (Date.now() > expiry) {
			this.invalidTargets.delete(chatId);
			return false;
		}
		return true;
	}

	private buildHeaders(cfg: OpenWaSettings, includeJson = true) {
		return {
			...(includeJson ? { "Content-Type": "application/json" } : {}),
			...(cfg.apiKey ? { "X-API-Key": cfg.apiKey, api_key: cfg.apiKey } : {}),
		};
	}

	private async resolveTransport(cfg: OpenWaSettings): Promise<{
		mode: "gateway" | "legacy";
		sessionId: string;
	}> {
		const now = Date.now();
		const isUuidLike =
			/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
				cfg.sessionId,
			);
		if (cfg.sessionId && isUuidLike) {
			return { mode: "gateway", sessionId: cfg.sessionId };
		}
		if (
			this.resolvedGatewayMode &&
			now - this.lastSessionLookup < 60_000 &&
			(this.resolvedGatewayMode === "legacy" || Boolean(this.autoSessionId))
		) {
			return {
				mode: this.resolvedGatewayMode,
				sessionId: this.autoSessionId,
			};
		}
		this.lastSessionLookup = now;
		try {
			const res = await fetch(`${cfg.apiUrl}/api/sessions`, {
				method: "GET",
				headers: this.buildHeaders(cfg, false),
				signal: AbortSignal.timeout(10_000),
			});
			if (res.status === 404) {
				this.resolvedGatewayMode = "legacy";
				this.autoSessionId = "";
				return { mode: "legacy", sessionId: "" };
			}
			if (res.ok) {
				const json = (await res.json().catch(() => null)) as unknown;
				const list = Array.isArray(json)
					? json
					: json && typeof json === "object"
						? Array.isArray((json as { data?: unknown }).data)
							? (json as { data: unknown[] }).data
							: Array.isArray((json as { sessions?: unknown }).sessions)
								? (json as { sessions: unknown[] }).sessions
								: []
						: [];
				const sessions = list
					.filter((item): item is Record<string, unknown> =>
						Boolean(item && typeof item === "object"),
					)
					.map((item) => ({
						id:
							(typeof item.id === "string" && item.id) ||
							(typeof item.sessionId === "string" && item.sessionId) ||
							"",
						name: typeof item.name === "string" ? item.name : "",
						status: String(item.status ?? "").toLowerCase(),
					}))
					.filter((s) => Boolean(s.id));
				const matchedByConfig = cfg.sessionId
					? sessions.find(
							(s) =>
								s.id === cfg.sessionId ||
								s.name.toLowerCase() === cfg.sessionId.toLowerCase(),
						)
					: undefined;
				const picked =
					matchedByConfig ??
					sessions.find(
						(s) =>
							s.status === "ready" ||
							s.status === "connected" ||
							s.status === "working" ||
							s.status === "open",
					) ??
					sessions[0];
				this.resolvedGatewayMode = "gateway";
				this.autoSessionId = picked?.id ?? cfg.sessionId;
				return { mode: "gateway", sessionId: this.autoSessionId };
			}
		} catch {
			// Fallback to gateway if configured
		}
		return {
			mode: this.resolvedGatewayMode ?? "gateway",
			sessionId: this.autoSessionId || cfg.sessionId,
		};
	}

	private async ensureNumberRegistered(
		cfg: OpenWaSettings,
		transport: { mode: "gateway" | "legacy"; sessionId: string },
		chatId: string,
	): Promise<boolean> {
		if (!chatId.endsWith("@c.us") || !cfg.antiBan.checkNumberBeforeSend) {
			return true;
		}
		const verifiedExpiry = this.verifiedTargets.get(chatId);
		if (verifiedExpiry && Date.now() < verifiedExpiry) return true;
		try {
			if (transport.mode === "gateway") {
				if (!transport.sessionId) return true;
				const digits = normalizeWhatsappNumber(chatId);
				if (!digits) return true;
				const res = await fetch(
					`${cfg.apiUrl}/api/sessions/${encodeURIComponent(transport.sessionId)}/contacts/check/${digits}`,
					{
						method: "GET",
						headers: this.buildHeaders(cfg, false),
						signal: AbortSignal.timeout(10_000),
					},
				);
				if (!res.ok) return true;
				const json = (await res.json().catch(() => null)) as {
					exists?: boolean;
					isRegistered?: boolean;
					numberExists?: boolean;
					data?: { exists?: boolean; isRegistered?: boolean };
				} | null;
				const info = json?.data ?? json;
				if (
					info &&
					(info.exists === false ||
						info.isRegistered === false ||
						json?.numberExists === false)
				) {
					this.invalidTargets.set(chatId, Date.now() + 24 * 3_600_000);
					this.logger.warn(
						`OpenWA pre-check: number not registered on WA, cached 24h (${chatId})`,
					);
					return false;
				}
				this.verifiedTargets.set(chatId, Date.now() + 7 * 86_400_000);
				return true;
			}
			const res = await this.postLegacyOpenWa(cfg, "checkNumberStatus", {
				contactId: chatId,
			});
			if (!res.ok) return true;
			const json = (await res.json().catch(() => null)) as {
				response?: { numberExists?: boolean; canReceiveMessage?: boolean };
				numberExists?: boolean;
				canReceiveMessage?: boolean;
			} | null;
			const info = json?.response ?? json;
			if (
				info &&
				(info.numberExists === false || info.canReceiveMessage === false)
			) {
				this.invalidTargets.set(chatId, Date.now() + 24 * 3_600_000);
				this.logger.warn(
					`OpenWA pre-check: number not registered on WA, cached 24h (${chatId})`,
				);
				return false;
			}
			this.verifiedTargets.set(chatId, Date.now() + 7 * 86_400_000);
			return true;
		} catch {
			return true;
		}
	}

	private async postLegacyOpenWa(
		cfg: OpenWaSettings,
		endpoint: string,
		args: Record<string, unknown>,
	) {
		return fetch(`${cfg.apiUrl}/${endpoint}`, {
			method: "POST",
			headers: this.buildHeaders(cfg, true),
			body: JSON.stringify({ args }),
			signal: AbortSignal.timeout(15_000),
		});
	}

	private async setTypingPresence(
		cfg: OpenWaSettings,
		transport: { mode: "gateway" | "legacy"; sessionId: string },
		chatId: string,
		typing: boolean,
	) {
		if (transport.mode === "gateway") {
			if (!transport.sessionId || !this.gatewayPresenceSupported) return;
			const res = await fetch(
				`${cfg.apiUrl}/api/sessions/${encodeURIComponent(transport.sessionId)}/chats/${encodeURIComponent(chatId)}/presence`,
				{
					method: "POST",
					headers: this.buildHeaders(cfg, true),
					body: JSON.stringify({ state: typing ? "typing" : "paused" }),
					signal: AbortSignal.timeout(8_000),
				},
			).catch(() => null);
			if (res?.status === 404) {
				this.gatewayPresenceSupported = false;
			}
			return;
		}
		await this.postLegacyOpenWa(cfg, "simulateTyping", {
			to: chatId,
			on: typing,
		}).catch(() => undefined);
	}

	private async executeSendText(
		chatId: string,
		content: string,
		options: {
			bypassAntiBan?: boolean;
			respectQuietHours?: boolean;
			respectRecipientCooldown?: boolean;
			isReply?: boolean;
		} = {},
	): Promise<boolean> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled || !cfg.apiUrl) return false;
		const now = Date.now();
		if (now < this.circuitOpenUntil) {
			this.logger.warn(
				`OpenWA anti-ban circuit breaker active until ${new Date(this.circuitOpenUntil).toISOString()}; skipped send`,
			);
			return false;
		}
		if (this.isTargetCachedInvalid(chatId)) {
			this.logger.warn(`OpenWA skipped cached invalid target ${chatId}`);
			return false;
		}

		const transport = await this.resolveTransport(cfg);
		if (transport.mode === "gateway" && !transport.sessionId) {
			throw new Error(
				"OpenWA sessionId tidak ditemukan / belum ada sesi aktif",
			);
		}

		const useAntiBan = cfg.antiBan.enabled && !options.bypassAntiBan;
		if (useAntiBan) {
			if (options.isReply) {
				// Direct reply to an incoming user message: never block on quiet hours or long batch pauses
				if (cfg.antiBan.simulateTyping) {
					await this.setTypingPresence(cfg, transport, chatId, true);
					await this.sleep(600 + Math.floor(Math.random() * 500));
				}
			} else {
				if (options.respectQuietHours && chatId.endsWith("@c.us")) {
					const currentHhmm = wibTimeStr(new Date(now));
					if (
						isWithinQuietHours(
							currentHhmm,
							cfg.antiBan.quietStart,
							cfg.antiBan.quietEnd,
						)
					) {
						this.logger.info(
							`OpenWA quiet hours (${cfg.antiBan.quietStart}-${cfg.antiBan.quietEnd} WIB): skipped automated personal message to ${chatId}`,
						);
						return false;
					}
				}

				if (
					options.respectRecipientCooldown &&
					cfg.antiBan.recipientCooldownSec > 0 &&
					chatId.endsWith("@c.us")
				) {
					const lastSent = this.lastSentPerRecipient.get(chatId) ?? 0;
					if (now - lastSent < cfg.antiBan.recipientCooldownSec * 1000) {
						this.logger.info(
							`OpenWA recipient cooldown (${cfg.antiBan.recipientCooldownSec}s) active for ${chatId}; skipped duplicate send`,
						);
						return false;
					}
				}

				this.pruneQuotaWindows(now);
				if (this.hourlySentTimestamps.length >= cfg.antiBan.maxPerHour) {
					this.logger.warn(
						`OpenWA anti-ban hourly quota reached (${cfg.antiBan.maxPerHour}/jam); skipped send to ${chatId}`,
					);
					return false;
				}
				if (this.dailySentTimestamps.length >= cfg.antiBan.maxPerDay) {
					this.logger.warn(
						`OpenWA anti-ban daily quota reached (${cfg.antiBan.maxPerDay}/hari); skipped send to ${chatId}`,
					);
					return false;
				}

				const registered = await this.ensureNumberRegistered(
					cfg,
					transport,
					chatId,
				);
				if (!registered) return false;

				const delayMs = computeAntiBanDelayMs(cfg.antiBan, this.batchCounter);
				await this.sleep(delayMs);

				if (cfg.antiBan.simulateTyping) {
					await this.setTypingPresence(cfg, transport, chatId, true);
					await this.sleep(computeTypingDurationMs(content.length));
				}
			}
		}

		try {
			const response =
				transport.mode === "gateway"
					? await fetch(
							`${cfg.apiUrl}/api/sessions/${encodeURIComponent(transport.sessionId)}/messages/send-text`,
							{
								method: "POST",
								headers: this.buildHeaders(cfg, true),
								body: JSON.stringify({ chatId, text: content }),
								signal: AbortSignal.timeout(15_000),
							},
						)
					: await this.postLegacyOpenWa(cfg, "sendText", {
							to: chatId,
							content,
						});
			if (useAntiBan && cfg.antiBan.simulateTyping) {
				await this.setTypingPresence(cfg, transport, chatId, false);
			}
			if (!response.ok) {
				const detail = await response.text().catch(() => "");
				if (
					/not registered|invalid wid|no lid/i.test(detail) &&
					chatId.endsWith("@c.us")
				) {
					this.invalidTargets.set(chatId, Date.now() + 24 * 3_600_000);
					this.logger.warn(
						`OpenWA cached unregistered number for 24h: ${chatId}`,
					);
					return false;
				}
				throw new Error(
					`OpenWA sendText HTTP ${response.status}${detail ? `: ${detail.slice(0, 120)}` : ""}`,
				);
			}
			const sentAt = Date.now();
			this.consecutiveErrors = 0;
			this.batchCounter++;
			this.hourlySentTimestamps.push(sentAt);
			this.dailySentTimestamps.push(sentAt);
			if (chatId.endsWith("@c.us")) {
				this.lastSentPerRecipient.set(chatId, sentAt);
			}
			return true;
		} catch (error) {
			this.consecutiveErrors++;
			if (cfg.antiBan.enabled && this.consecutiveErrors >= 5) {
				this.circuitOpenUntil = Date.now() + 5 * 60_000;
				this.logger.error(
					"OpenWA anti-ban circuit breaker triggered after 5 consecutive failures (cooldown 5m)",
				);
			}
			throw error;
		}
	}

	async sendText(
		to: string,
		content: string,
		options: {
			bypassAntiBan?: boolean;
			respectQuietHours?: boolean;
			respectRecipientCooldown?: boolean;
			isReply?: boolean;
		} = {},
	): Promise<boolean> {
		const chatId = formatWhatsAppChatId(to);
		if (!chatId) return false;
		if (options.isReply) {
			return this.executeSendText(chatId, content, options);
		}
		const task = this.sendChain.then(
			() => this.executeSendText(chatId, content, options),
			() => this.executeSendText(chatId, content, options),
		);
		this.sendChain = task.catch(() => false);
		return task;
	}

	async sendGroupNotification(message: string): Promise<boolean> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled || !cfg.groupId) return false;
		return this.sendText(cfg.groupId, message);
	}

	private async resolveScheduleAlertForScan(data: {
		employeeId?: number;
		timestamp?: Date | string;
		type: "IN" | "OUT";
		status: string;
	}) {
		if (!data.employeeId || !data.timestamp) {
			const fallbackStatusLabel =
				data.status === "LATE"
					? "⚠️ Terlambat"
					: data.status === "EARLY_OUT"
						? "⚠️ Pulang Cepat"
						: data.status === "ABSENT"
							? "⚠️ Di Luar Rentang Jam Shift"
							: "Tepat Waktu";
			return {
				effectiveType: data.type,
				statusLabel: fallbackStatusLabel,
				shiftName: null as string | null,
				shiftWindow: null as string | null,
			};
		}
		const scanDate =
			data.timestamp instanceof Date
				? data.timestamp
				: new Date(data.timestamp);
		const { dateStr, start, end } = wibDayRange(scanDate);
		try {
			const [[emp], allShifts, assignments, dayLogs, [holiday]] =
				await Promise.all([
					this.db
						.select({ shiftIds: schema.employees.shiftIds })
						.from(schema.employees)
						.where(eq(schema.employees.id, data.employeeId))
						.limit(1),
					this.db
						.select()
						.from(schema.shifts)
						.where(eq(schema.shifts.isActive, true)),
					this.db
						.select()
						.from(schema.employeeShiftAssignments)
						.where(
							eq(schema.employeeShiftAssignments.employeeId, data.employeeId),
						),
					this.db
						.select({
							id: schema.attendanceLogs.id,
							employeeId: schema.attendanceLogs.employeeId,
							timestamp: schema.attendanceLogs.timestamp,
							type: schema.attendanceLogs.type,
							status: schema.attendanceLogs.status,
						})
						.from(schema.attendanceLogs)
						.where(
							and(
								eq(schema.attendanceLogs.employeeId, data.employeeId),
								between(schema.attendanceLogs.timestamp, start, end),
							),
						),
					this.db
						.select({ name: schema.holidays.name })
						.from(schema.holidays)
						.where(eq(schema.holidays.date, dateStr))
						.limit(1),
				]);

			const candidateShifts = getCandidateShiftsForDate(
				data.employeeId,
				emp?.shiftIds ?? [],
				assignments,
				allShifts,
				dateStr,
			);
			return evaluateScanForAlert({
				scanTimestamp: scanDate,
				rawType: data.type,
				rawStatus: data.status,
				dayLogs,
				candidateShifts,
				holidayName: holiday?.name ?? null,
			});
		} catch (error) {
			this.logger.warn(
				`OpenWA schedule alert lookup failed: ${(error as Error).message}`,
			);
			return {
				effectiveType: data.type,
				statusLabel:
					data.status === "LATE"
						? "⚠️ Terlambat"
						: data.status === "EARLY_OUT"
							? "⚠️ Pulang Cepat"
							: data.status === "ABSENT"
								? "⚠️ Di Luar Rentang Jam Shift"
								: "Tepat Waktu",
				shiftName: null as string | null,
				shiftWindow: null as string | null,
			};
		}
	}

	async sendAttendanceAlert(data: {
		employeeId?: number;
		timestamp?: Date | string;
		name: string;
		time: string;
		type: "IN" | "OUT";
		status: string;
		device: string;
		whatsappPhone?: string | null;
	}): Promise<void> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled) return;
		const resolved = await this.resolveScheduleAlertForScan(data);
		const icon = resolved.effectiveType === "IN" ? "✅" : "🚪";
		const typeLabel = resolved.effectiveType === "IN" ? "Masuk" : "Pulang";
		const shiftLine = resolved.shiftName
			? `\n📅 Shift: *${resolved.shiftName}* (${resolved.shiftWindow})`
			: "";

		if (cfg.notifyAttendanceGroup && cfg.groupId) {
			await this.sendText(
				cfg.groupId,
				`${icon} *Absensi Baru*\n━━━━━━━━━━━━━━━━━━━━\n👤 *${data.name}*\n🕒 ${data.time}${shiftLine}\n🏷️ ${typeLabel} (${resolved.statusLabel})\n📍 ${data.device}`,
			);
		}

		if (cfg.notifyAttendanceEmployee && data.whatsappPhone) {
			try {
				await this.sendText(
					data.whatsappPhone,
					`${icon} *Konfirmasi Presensi*\nHalo *${data.name}*,\nPresensi *${typeLabel}* Anda telah tercatat.\n\n🕒 Waktu: ${data.time}${shiftLine}\n📌 Status: ${resolved.statusLabel}\n📍 Mesin: ${data.device}`,
					{ respectRecipientCooldown: true },
				);
			} catch (error) {
				this.logger.warn(
					`OpenWA personal attendance alert failed for ${data.name}: ${(error as Error).message}`,
				);
			}
		}
	}

	async sendMissingClockInReminder(
		employee: { name: string; whatsappPhone: string | null },
		shift: { name: string; startTime: string; endTime: string },
		dateStr: string,
		index = 0,
	): Promise<boolean> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled || !cfg.notifyMissingClockIn || !employee.whatsappPhone) {
			return false;
		}
		const greeting = pickGreeting(
			"morning",
			cfg.antiBan.messageVariation,
			index,
		);
		const refTag = cfg.antiBan.messageVariation
			? `\n\n_Ref: IN-${dateStr.replace(/-/g, "")}-${index + 1}_`
			: "";
		return this.sendText(
			employee.whatsappPhone,
			`⏰ *Pengingat Belum Absen Masuk*\n${greeting} *${employee.name}*,\nAnda belum tercatat melakukan absensi masuk hari ini (${dateStr}).\n\n📅 Shift: *${shift.name}* (${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)} WIB)\nSilakan segera melakukan presensi di mesin fingerprint, atau balas */izin <alasan>* jika berhalangan hadir.${refTag}`,
			{ respectQuietHours: true, respectRecipientCooldown: true },
		);
	}

	async sendMissingClockOutReminder(
		employee: { name: string; whatsappPhone: string | null },
		dateStr: string,
		index = 0,
		shift?: {
			name: string;
			startTime: string;
			endTime: string;
			maxOutTime?: string | null;
		},
	): Promise<boolean> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled || !cfg.notifyMissingClockOut || !employee.whatsappPhone) {
			return false;
		}
		const greeting = pickGreeting(
			"evening",
			cfg.antiBan.messageVariation,
			index,
		);
		const shiftInfo = shift
			? `\n\n📅 Shift: *${shift.name}* (${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)} WIB)${shift.maxOutTime ? `\n⏳ Batas absen pulang: *${shift.maxOutTime.slice(0, 5)} WIB*` : ""}`
			: "";
		const refTag = cfg.antiBan.messageVariation
			? `\n\n_Ref: OUT-${dateStr.replace(/-/g, "")}-${index + 1}_`
			: "";
		return this.sendText(
			employee.whatsappPhone,
			`⚠️ *Pengingat Lupa Absen Pulang*\n${greeting} *${employee.name}*,\nSistem mendeteksi Anda sudah absen masuk tetapi belum tercatat absen pulang untuk hari ini (${dateStr}).${shiftInfo}\nMohon segera lakukan presensi pulang atau hubungi HRD bila ada kendala.${refTag}`,
			{ respectQuietHours: true, respectRecipientCooldown: true },
		);
	}

	private isDuplicateWebhookMessage(messageId: string | null): boolean {
		if (!messageId) return false;
		const now = Date.now();
		for (const [id, expiry] of this.processedWebhookIds) {
			if (expiry <= now) this.processedWebhookIds.delete(id);
		}
		if (this.processedWebhookIds.has(messageId)) return true;
		this.processedWebhookIds.set(messageId, now + 5 * 60_000);
		return false;
	}

	async handleWebhook(payload: unknown): Promise<{ handled: boolean }> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled) return { handled: false };
		const msg = parseOpenWaIncomingEvent(payload);
		if (!msg || msg.fromMe || msg.chatId === "status@broadcast") {
			return { handled: false };
		}
		const messageId = extractOpenWaMessageId(payload);
		if (this.isDuplicateWebhookMessage(messageId)) {
			return { handled: true };
		}

		const [rawCmd = "", ...args] = msg.body.trim().split(/\s+/);
		const command = rawCmd.replace(/^[/!]/, "").toLowerCase();

		switch (command) {
			case "start":
			case "menu":
			case "help":
			case "halo":
				await this.sendText(
					msg.chatId,
					`*🏢 Bot WhatsApp ADMS Presensi*\n━━━━━━━━━━━━━━━━━━━━\nPerintah yang tersedia:\n• */hariini* — Status absen & shift Anda hari ini\n• */jadwal* — Jadwal shift aktif Anda\n• */absenku* atau */laporan [bulan tahun]* — Rekap kehadiran & potongan bulan ini\n• */izin <alasan>* — Ajukan izin hari ini\n• */dashboard* — Ringkasan kehadiran hari ini (khusus grup admin)\n• */menu* — Tampilkan menu ini`,
					{ isReply: true },
				);
				return { handled: true };
			case "dashboard":
				await this.handleDashboardCommand(msg.chatId);
				return { handled: true };
			case "hariini":
				await this.handleTodayCommand(msg);
				return { handled: true };
			case "jadwal":
			case "schedule":
			case "shift":
				await this.handleScheduleCommand(msg);
				return { handled: true };
			case "absenku":
			case "laporan":
			case "rekap":
				await this.handleMyAttendanceCommand(msg, args);
				return { handled: true };
			case "izin":
				await this.handleLeaveCommand(msg, args.join(" "));
				return { handled: true };
			default:
				return { handled: false };
		}
	}

	private async findEmployeeBySender(senderId: string) {
		const normalized = normalizeWhatsappNumber(senderId);
		if (!normalized) return null;
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(
				and(
					eq(schema.employees.whatsappPhone, normalized),
					eq(schema.employees.isActive, true),
				),
			)
			.limit(1);
		if (employee) return employee;
		// Fallback for legacy unnormalized phone formats in DB (e.g. 0812... or +62 812...)
		const candidates = await this.db
			.select()
			.from(schema.employees)
			.where(eq(schema.employees.isActive, true));
		return (
			candidates.find(
				(emp) =>
					emp.whatsappPhone &&
					normalizeWhatsappNumber(emp.whatsappPhone) === normalized,
			) ?? null
		);
	}

	private async handleDashboardCommand(chatId: string) {
		const cfg = this.config;
		if (!cfg.groupId || formatWhatsAppChatId(cfg.groupId) !== chatId) {
			await this.sendText(
				chatId,
				"🔒 Perintah */dashboard* hanya tersedia di grup admin resmi.",
				{ isReply: true },
			);
			return;
		}
		const { dateStr, start, end } = wibDayRange();
		const [
			activeEmployees,
			allShifts,
			assignments,
			todayLogs,
			approvedLeaves,
			[holiday],
			[online],
			[totalDevices],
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
			this.db
				.select({ count: sql<number>`count(*)` })
				.from(schema.devices)
				.where(eq(schema.devices.isOnline, true)),
			this.db.select({ count: sql<number>`count(*)` }).from(schema.devices),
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

		const holidayLine = summary.holidayName
			? `\n🗓️ Hari Libur: *${summary.holidayName}*`
			: "";
		const offLine =
			summary.offSchedule > 0 && !summary.holidayName
				? `\n🛌 Libur/Off Shift: *${summary.offSchedule}*`
				: "";

		await this.sendText(
			chatId,
			`📊 *Dashboard Kehadiran (${dateStr})*${holidayLine}\n━━━━━━━━━━━━━━━━━━━━\n👥 Pegawai Terjadwal: *${summary.scheduled}/${summary.totalActive}*\n✅ Hadir: *${summary.present}* (Tepat: ${summary.onTime}, Terlambat: ${summary.late}, Pulang Cepat: ${summary.earlyOut})\n🏖️ Cuti / Izin: *${summary.leave}*\n⏳ Belum Absen: *${summary.absent}*\n⚠️ Belum Absen Pulang: *${summary.missingClockOut}*${offLine}\n📡 Perangkat: *${Number(online?.count ?? 0)}/${Number(totalDevices?.count ?? 0)}* online`,
			{ isReply: true },
		);
	}

	private async handleTodayCommand(msg: OpenWaIncomingMessage) {
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin untuk mendaftarkan nomor WA Anda.",
				{ isReply: true },
			);
			return;
		}
		const { dateStr, start, end } = wibDayRange();
		const [allShifts, assignments, logs, [holiday], approvedLeaves] =
			await Promise.all([
				this.db
					.select()
					.from(schema.shifts)
					.where(eq(schema.shifts.isActive, true)),
				this.db
					.select()
					.from(schema.employeeShiftAssignments)
					.where(eq(schema.employeeShiftAssignments.employeeId, employee.id)),
				this.db
					.select()
					.from(schema.attendanceLogs)
					.where(
						and(
							eq(schema.attendanceLogs.employeeId, employee.id),
							between(schema.attendanceLogs.timestamp, start, end),
						),
					),
				this.db
					.select({ name: schema.holidays.name })
					.from(schema.holidays)
					.where(eq(schema.holidays.date, dateStr))
					.limit(1),
				this.db
					.select()
					.from(schema.leaves)
					.where(
						and(
							eq(schema.leaves.employeeId, employee.id),
							eq(schema.leaves.status, "APPROVED"),
							lte(schema.leaves.startDate, dateStr),
							gte(schema.leaves.endDate, dateStr),
						),
					),
			]);

		const candidateShifts = getCandidateShiftsForDate(
			employee.id,
			employee.shiftIds,
			assignments,
			allShifts,
			dateStr,
		);
		const { shift, inLog, outLog } = selectBestShiftForDay(
			logs,
			candidateShifts,
		);
		const isHoliday = Boolean(holiday);
		const isWorkDay = Boolean(shift) && !isHoliday;
		const evaluated = evaluateRecapDay({
			dateStr,
			todayStr: dateStr,
			isWorkDay,
			hasApprovedLeave: approvedLeaves.length > 0,
			inLog,
			outLog,
			shift,
		});

		const shiftLabel = isHoliday
			? `Hari Libur (${holiday?.name})`
			: shift
				? `${shift.name} (${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)} WIB)`
				: "Tidak ada jadwal shift hari ini";
		const statusLabel = isHoliday
			? `Libur (${holiday?.name})`
			: formatIndonesianStatus(
					evaluated.status,
					evaluated.lateMinutes,
					evaluated.earlyOutMinutes,
				);

		await this.sendText(
			msg.chatId,
			`📋 *Status Presensi Hari Ini (${dateStr})*\n👤 *${employee.name}* (${employee.employeeCode})\n📅 Shift: *${shiftLabel}*\n━━━━━━━━━━━━━━━━━━━━\n🟢 Masuk: *${inLog ? `${wibTimeStr(inLog.timestamp)} WIB` : "Belum tercatat"}*\n🚪 Pulang: *${outLog ? `${wibTimeStr(outLog.timestamp)} WIB` : "Belum tercatat"}*\n📌 Status: *${statusLabel}*`,
			{ isReply: true },
		);
	}

	private async handleScheduleCommand(msg: OpenWaIncomingMessage) {
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin untuk mendaftarkan nomor WA Anda.",
				{ isReply: true },
			);
			return;
		}
		const { dateStr } = wibDayRange();
		const [allShifts, assignments, [holiday]] = await Promise.all([
			this.db
				.select()
				.from(schema.shifts)
				.where(eq(schema.shifts.isActive, true)),
			this.db
				.select()
				.from(schema.employeeShiftAssignments)
				.where(eq(schema.employeeShiftAssignments.employeeId, employee.id)),
			this.db
				.select({ name: schema.holidays.name })
				.from(schema.holidays)
				.where(eq(schema.holidays.date, dateStr))
				.limit(1),
		]);

		const datedShiftIds = assignments
			.filter(
				(a) => a.startDate <= dateStr && (!a.endDate || a.endDate >= dateStr),
			)
			.map((a) => a.shiftId);
		const activeShiftIds = new Set<number>(
			datedShiftIds.length ? datedShiftIds : employee.shiftIds,
		);
		const activeShifts = allShifts
			.filter(
				(s) =>
					activeShiftIds.has(s.id) &&
					(!s.effectiveFrom || dateStr >= s.effectiveFrom) &&
					(!s.effectiveTo || dateStr <= s.effectiveTo),
			)
			.sort(
				(a, b) =>
					(b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? "") ||
					a.id - b.id,
			);

		if (!activeShifts.length) {
			await this.sendText(
				msg.chatId,
				`📅 *Jadwal Shift — ${employee.name}*\n━━━━━━━━━━━━━━━━━━━━\nBelum ada jadwal shift aktif yang ditugaskan. Silakan hubungi HRD/Admin.`,
				{ isReply: true },
			);
			return;
		}

		const lines = activeShifts.map((s) => {
			const tolIn =
				s.toleranceMinutes > 0 ? ` (tol. ${s.toleranceMinutes} mnt)` : "";
			const tolOut =
				s.earlyOutTolerance > 0
					? ` (tol. pulang ${s.earlyOutTolerance} mnt)`
					: "";
			const winIn =
				s.minInTime || s.maxLateTime
					? `\n   ↳ Rentang masuk: ${s.minInTime?.slice(0, 5) ?? "00:00"}–${s.maxLateTime?.slice(0, 5) ?? "-"} WIB`
					: "";
			const winOut =
				s.minOutTime || s.maxOutTime
					? `\n   ↳ Rentang pulang: ${s.minOutTime?.slice(0, 5) ?? "-"}–${s.maxOutTime?.slice(0, 5) ?? "23:59"} WIB`
					: "";
			return `• *${s.name}*\n  🕒 ${s.startTime.slice(0, 5)}–${s.endTime.slice(0, 5)} WIB${tolIn}${tolOut}\n  📆 Hari: ${formatWorkDaysId(s.workDays)}${winIn}${winOut}`;
		});

		const todayShifts = getCandidateShiftsForDate(
			employee.id,
			employee.shiftIds,
			assignments,
			allShifts,
			dateStr,
		);
		const todayNote = holiday
			? `\n\n🗓️ Hari ini (${dateStr}): *Hari Libur — ${holiday.name}*`
			: todayShifts[0]
				? `\n\n📌 Hari ini (${dateStr}): *${todayShifts[0].name}* (${todayShifts[0].startTime.slice(0, 5)}–${todayShifts[0].endTime.slice(0, 5)} WIB)`
				: `\n\n📌 Hari ini (${dateStr}): *Libur / Off Shift*`;

		await this.sendText(
			msg.chatId,
			`📅 *Jadwal Shift — ${employee.name}*\n━━━━━━━━━━━━━━━━━━━━\n${lines.join("\n\n")}${todayNote}`,
			{ isReply: true },
		);
	}

	private async handleMyAttendanceCommand(
		msg: OpenWaIncomingMessage,
		args: string[] = [],
	) {
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin untuk mendaftarkan nomor WA Anda.",
				{ isReply: true },
			);
			return;
		}
		const { month, year } = parseMonthYearArgs(args);
		const { start, end, startDate, endDate } = wibMonthRange(year, month);
		const todayStr = wibDateStr();
		const [allShifts, assignments, logs, holidayRows, approvedLeaves] =
			await Promise.all([
				this.db.select().from(schema.shifts),
				this.db
					.select()
					.from(schema.employeeShiftAssignments)
					.where(eq(schema.employeeShiftAssignments.employeeId, employee.id)),
				this.db
					.select()
					.from(schema.attendanceLogs)
					.where(
						and(
							eq(schema.attendanceLogs.employeeId, employee.id),
							gte(schema.attendanceLogs.timestamp, start),
							lte(schema.attendanceLogs.timestamp, end),
						),
					),
				this.db
					.select({ date: schema.holidays.date })
					.from(schema.holidays)
					.where(between(schema.holidays.date, startDate, endDate)),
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
							eq(schema.leaves.employeeId, employee.id),
							eq(schema.leaves.status, "APPROVED"),
							lte(schema.leaves.startDate, endDate),
							gte(schema.leaves.endDate, startDate),
						),
					),
			]);

		const recap = buildEmployeeMonthlyRecap({
			employeeId: employee.id,
			employeeShiftIds: employee.shiftIds,
			assignments,
			allShifts,
			logs,
			holidays: new Set(holidayRows.map((h) => h.date)),
			approvedLeaves,
			year,
			month,
			todayStr,
		});

		const periodLabel = `${MONTH_NAMES_ID[month - 1] ?? month} ${year}`;
		const shiftText = recap.shiftNames.join(", ") || "-";
		const p = recap.penalty;
		const penaltyDetail = [
			p.penaltyMins > 0 ? `Akumulasi menit ${p.penaltyMins}h` : null,
			p.penaltyPunch > 0 ? `Lupa absen ${p.penaltyPunch}h` : null,
			p.totalAbsent > 0 ? `Alpa ${p.totalAbsent}h` : null,
			p.totalLeave > 0 ? `Cuti/Izin ${p.totalLeave}h` : null,
		]
			.filter(Boolean)
			.join(" + ");

		await this.sendText(
			msg.chatId,
			`👤 *Laporan Presensi — ${employee.name}*\n📅 Periode: *${periodLabel}*\n🏷️ Shift: ${shiftText}\n━━━━━━━━━━━━━━━━━━━━\n✅ Hadir: *${recap.totalPresent} hari* (dari ${recap.totalWorkDays} hari kerja)\n⚠️ Terlambat: *${recap.totalLate} kali* (${recap.totalLateMinutesSum} mnt)\n🏃 Pulang Cepat: *${recap.totalEarlyOut} kali* (${recap.totalEarlyOutMinutesSum} mnt)\n🏖️ Cuti / Izin: *${recap.totalLeave} hari*\n❌ Tidak Hadir (Alpa): *${recap.totalAbsent} hari*\n⏰ Lupa Absen (1x scan): *${p.missed} hari*\n📉 Total Potongan: *${p.total} hari*${penaltyDetail ? `\n   ↳ _${penaltyDetail}_` : ""}`,
			{ isReply: true },
		);
	}

	private async handleLeaveCommand(msg: OpenWaIncomingMessage, reason: string) {
		const trimmed = reason.trim();
		if (!trimmed) {
			await this.sendText(
				msg.chatId,
				"ℹ️ Format pengajuan izin:\n*/izin <alasan>*\nContoh: */izin Urusan keluarga mendesak*",
				{ isReply: true },
			);
			return;
		}
		if (trimmed.length > 500) {
			await this.sendText(msg.chatId, "⚠️ Alasan izin maksimal 500 karakter.", {
				isReply: true,
			});
			return;
		}
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin terlebih dahulu.",
				{ isReply: true },
			);
			return;
		}
		const today = wibDateStr();
		const [year = 2026, month = 1] = today.split("-").map(Number);
		const [lockedFund] = await this.db
			.select({ status: schema.jaspelFunds.status })
			.from(schema.jaspelFunds)
			.where(
				and(
					eq(schema.jaspelFunds.month, month),
					eq(schema.jaspelFunds.year, year),
				),
			)
			.limit(1);
		if (lockedFund && lockedFund.status !== "DRAFT") {
			await this.sendText(
				msg.chatId,
				"⚠️ Periode Jaspel bulan ini sudah dikunci. Silakan hubungi HRD/Admin.",
				{ isReply: true },
			);
			return;
		}
		const overlap = await this.db
			.select({ id: schema.leaves.id })
			.from(schema.leaves)
			.where(
				and(
					eq(schema.leaves.employeeId, employee.id),
					inArray(schema.leaves.status, ["PENDING", "APPROVED"]),
					lte(schema.leaves.startDate, today),
					gte(schema.leaves.endDate, today),
				),
			)
			.limit(1);
		if (overlap.length > 0) {
			await this.sendText(
				msg.chatId,
				"⚠️ Anda sudah memiliki pengajuan cuti/izin aktif untuk hari ini.",
				{ isReply: true },
			);
			return;
		}
		await this.db.insert(schema.leaves).values({
			employeeId: employee.id,
			type: "PERMISSION",
			startDate: today,
			endDate: today,
			reason: trimmed,
			status: "PENDING",
		});
		if (this.config.notifyLeave && this.config.groupId) {
			await this.sendText(
				this.config.groupId,
				`📨 *PENGAJUAN IZIN BARU (via WA)*\n━━━━━━━━━━━━━━━━━━━━\n👤 *${employee.name}* (${employee.employeeCode})\n📅 Tanggal: ${today}\n📝 Alasan: ${trimmed}\n⏳ Status: Menunggu Persetujuan`,
			).catch(() => undefined);
		}
		await this.sendText(
			msg.chatId,
			`✅ Pengajuan izin Anda untuk tanggal *${today}* berhasil dikirim dan menunggu persetujuan HRD/Admin.`,
			{ isReply: true },
		);
	}
}
