import { createHmac, timingSafeEqual } from "node:crypto";
import * as schema from "@adms/database";
import { and, between, eq, gte, inArray, lte, sql } from "drizzle-orm";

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
	const cleaned = raw.trim().replace(/@[a-z.]+$/i, "");
	const digits = cleaned.replace(/\D+/g, "");
	if (!digits) return "";
	if (digits.startsWith("0")) return `62${digits.slice(1)}`;
	if (digits.startsWith("8")) return `62${digits}`;
	return digits;
}

export function formatWhatsAppChatId(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	if (trimmed.endsWith("@g.us") || trimmed.endsWith("@c.us")) {
		return trimmed;
	}
	const digits = normalizeWhatsappNumber(trimmed);
	return digits ? `${digits}@c.us` : "";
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

export function parseOpenWaIncomingEvent(
	payload: unknown,
): OpenWaIncomingMessage | null {
	if (!payload || typeof payload !== "object") return null;
	const root = payload as Record<string, unknown>;
	const event =
		typeof root.event === "string" ? root.event : "message.received";
	if (
		event !== "message.received" &&
		event !== "onMessage" &&
		event !== "onAnyMessage"
	) {
		return null;
	}
	const data = (
		root.data && typeof root.data === "object" ? root.data : root
	) as Record<string, unknown>;
	const body =
		typeof data.body === "string"
			? data.body
			: typeof data.text === "string"
				? data.text
				: "";
	const from = typeof data.from === "string" ? data.from : "";
	const chatId = typeof data.chatId === "string" ? data.chatId : from;
	const senderObj =
		data.sender && typeof data.sender === "object"
			? (data.sender as Record<string, unknown>)
			: null;
	const senderId =
		(typeof senderObj?.id === "string" ? senderObj.id : "") ||
		(typeof data.author === "string" ? data.author : "") ||
		from;
	const isGroupMsg =
		Boolean(data.isGroupMsg) ||
		chatId.endsWith("@g.us") ||
		from.endsWith("@g.us");
	const fromMe = Boolean(data.fromMe);
	if (!chatId || !body.trim()) return null;
	return { from, chatId, senderId, body: body.trim(), isGroupMsg, fromMe };
}

function wibDateStr(now = new Date()): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Jakarta",
	}).format(now);
}

function wibDayRange(now = new Date()) {
	const dateStr = wibDateStr(now);
	const start = new Date(`${dateStr}T00:00:00+07:00`);
	return { dateStr, start, end: new Date(start.getTime() + 86_400_000 - 1) };
}

function wibMonthRange(now = new Date()) {
	const dateStr = wibDateStr(now);
	const [y = 2026, m = 1] = dateStr.split("-").map(Number);
	const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
	const mm = String(m).padStart(2, "0");
	const dd = String(daysInMonth).padStart(2, "0");
	return {
		start: new Date(`${y}-${mm}-01T00:00:00+07:00`),
		end: new Date(`${y}-${mm}-${dd}T23:59:59.999+07:00`),
	};
}

function formatWibTime(date: Date): string {
	return new Intl.DateTimeFormat("id-ID", {
		timeZone: "Asia/Jakarta",
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	}).format(date);
}

export class OpenWaClient {
	private config: OpenWaSettings = {
		enabled: false,
		apiUrl: "",
		sessionId: "",
		apiKey: "",
		webhookSecret: "",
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
			if (options.respectQuietHours && chatId.endsWith("@c.us")) {
				const currentHhmm = formatWibTime(new Date(now));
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
		} = {},
	): Promise<boolean> {
		const chatId = formatWhatsAppChatId(to);
		if (!chatId) return false;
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

	async sendAttendanceAlert(data: {
		name: string;
		time: string;
		type: "IN" | "OUT";
		status: string;
		device: string;
		whatsappPhone?: string | null;
	}): Promise<void> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled) return;
		const icon = data.type === "IN" ? "✅" : "🚪";
		const typeLabel = data.type === "IN" ? "Masuk" : "Keluar";
		const statusLabel =
			data.status === "LATE"
				? "⚠️ Terlambat"
				: data.status === "EARLY_OUT"
					? "⚠️ Pulang Cepat"
					: "Tepat Waktu";

		if (cfg.notifyAttendanceGroup && cfg.groupId) {
			await this.sendText(
				cfg.groupId,
				`${icon} *Absensi Baru*\n━━━━━━━━━━━━━━━━━━━━\n👤 *${data.name}*\n🕒 ${data.time}\n🏷️ ${typeLabel} (${statusLabel})\n📍 ${data.device}`,
			);
		}

		if (cfg.notifyAttendanceEmployee && data.whatsappPhone) {
			try {
				await this.sendText(
					data.whatsappPhone,
					`${icon} *Konfirmasi Presensi*\nHalo *${data.name}*,\nPresensi *${typeLabel}* Anda telah tercatat.\n\n🕒 Waktu: ${data.time}\n📌 Status: ${statusLabel}\n📍 Mesin: ${data.device}`,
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
			`⏰ *Pengingat Belum Absen Pagi/Masuk*\n${greeting} *${employee.name}*,\nAnda belum tercatat melakukan absensi masuk hari ini (${dateStr}).\n\n📅 Shift: *${shift.name}* (${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)} WIB)\nSilakan segera melakukan presensi di mesin fingerprint, atau balas */izin <alasan>* jika berhalangan hadir.${refTag}`,
			{ respectQuietHours: true, respectRecipientCooldown: true },
		);
	}

	async sendMissingClockOutReminder(
		employee: { name: string; whatsappPhone: string | null },
		dateStr: string,
		index = 0,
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
		const refTag = cfg.antiBan.messageVariation
			? `\n\n_Ref: OUT-${dateStr.replace(/-/g, "")}-${index + 1}_`
			: "";
		return this.sendText(
			employee.whatsappPhone,
			`⚠️ *Pengingat Lupa Absen Pulang*\n${greeting} *${employee.name}*,\nSistem mendeteksi Anda sudah absen masuk tetapi belum tercatat absen pulang untuk hari ini (${dateStr}). Mohon segera lakukan presensi pulang atau hubungi HRD bila ada kendala.${refTag}`,
			{ respectQuietHours: true, respectRecipientCooldown: true },
		);
	}

	async handleWebhook(payload: unknown): Promise<{ handled: boolean }> {
		const cfg = await this.refreshSettings(false);
		if (!cfg.enabled) return { handled: false };
		const msg = parseOpenWaIncomingEvent(payload);
		if (!msg || msg.fromMe || msg.chatId === "status@broadcast") {
			return { handled: false };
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
					`*🏢 Bot WhatsApp ADMS Presensi*\n━━━━━━━━━━━━━━━━━━━━\nPerintah yang tersedia:\n• */hariini* — Status absen Anda hari ini\n• */absenku* — Rekap kehadiran bulan ini\n• */izin <alasan>* — Ajukan izin hari ini\n• */dashboard* — Ringkasan hari ini (khusus grup admin)\n• */menu* — Tampilkan menu ini`,
				);
				return { handled: true };
			case "dashboard":
				await this.handleDashboardCommand(msg.chatId);
				return { handled: true };
			case "hariini":
				await this.handleTodayCommand(msg);
				return { handled: true };
			case "absenku":
				await this.handleMyAttendanceCommand(msg);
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
		return employee ?? null;
	}

	private async handleDashboardCommand(chatId: string) {
		const cfg = this.config;
		if (!cfg.groupId || formatWhatsAppChatId(cfg.groupId) !== chatId) {
			await this.sendText(
				chatId,
				"🔒 Perintah */dashboard* hanya tersedia di grup admin resmi.",
			);
			return;
		}
		const { start, end } = wibDayRange();
		const [employeesCount] = await this.db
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
		const [online] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.devices)
			.where(eq(schema.devices.isOnline, true));
		const [totalDevices] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.devices);
		const total = Number(employeesCount?.count ?? 0);
		const present = new Set(logs.map((l) => l.employeeId)).size;
		const late = new Set(
			logs
				.filter((l) => l.type === "IN" && l.status === "LATE")
				.map((l) => l.employeeId),
		).size;
		await this.sendText(
			chatId,
			`📊 *Dashboard Hari Ini*\n━━━━━━━━━━━━━━━━━━━━\n👥 Total Pegawai Aktif: *${total}*\n✅ Hadir: *${present}*\n⚠️ Terlambat: *${late}*\n❌ Belum Absen: *${Math.max(0, total - present)}*\n📡 Perangkat: *${Number(online?.count ?? 0)}/${Number(totalDevices?.count ?? 0)}* online`,
		);
	}

	private async handleTodayCommand(msg: OpenWaIncomingMessage) {
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin untuk mendaftarkan nomor WA Anda.",
			);
			return;
		}
		const { dateStr, start, end } = wibDayRange();
		const logs = await this.db
			.select()
			.from(schema.attendanceLogs)
			.where(
				and(
					eq(schema.attendanceLogs.employeeId, employee.id),
					between(schema.attendanceLogs.timestamp, start, end),
				),
			);
		const sorted = [...logs].sort(
			(a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
		);
		const inLog = sorted.find((l) => l.type === "IN") ?? sorted[0];
		const outLog =
			[...sorted].reverse().find((l) => l.type === "OUT") ??
			(sorted.length > 1 ? sorted[sorted.length - 1] : undefined);
		await this.sendText(
			msg.chatId,
			`📋 *Status Presensi Hari Ini (${dateStr})*\n👤 *${employee.name}*\n━━━━━━━━━━━━━━━━━━━━\n🟢 Masuk: *${inLog ? `${formatWibTime(inLog.timestamp)} WIB` : "Belum tercatat"}*\n🚪 Pulang: *${outLog && outLog.id !== inLog?.id ? `${formatWibTime(outLog.timestamp)} WIB` : "Belum tercatat"}*`,
		);
	}

	private async handleMyAttendanceCommand(msg: OpenWaIncomingMessage) {
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin untuk mendaftarkan nomor WA Anda.",
			);
			return;
		}
		const { start, end } = wibMonthRange();
		const logs = await this.db
			.select()
			.from(schema.attendanceLogs)
			.where(
				and(
					eq(schema.attendanceLogs.employeeId, employee.id),
					gte(schema.attendanceLogs.timestamp, start),
					lte(schema.attendanceLogs.timestamp, end),
				),
			);
		const presentDays = new Set(logs.map((l) => wibDateStr(l.timestamp))).size;
		const lateCount = logs.filter(
			(l) => l.type === "IN" && l.status === "LATE",
		).length;
		const earlyOutCount = logs.filter(
			(l) => l.type === "OUT" && l.status === "EARLY_OUT",
		).length;
		await this.sendText(
			msg.chatId,
			`👤 *Rekap Bulan Ini — ${employee.name}*\n━━━━━━━━━━━━━━━━━━━━\n✅ Hadir: *${presentDays} hari*\n⚠️ Terlambat: *${lateCount} kali*\n🏃 Pulang Cepat: *${earlyOutCount} kali*`,
		);
	}

	private async handleLeaveCommand(msg: OpenWaIncomingMessage, reason: string) {
		const trimmed = reason.trim();
		if (!trimmed) {
			await this.sendText(
				msg.chatId,
				"ℹ️ Format pengajuan izin:\n*/izin <alasan>*\nContoh: */izin Urusan keluarga mendesak*",
			);
			return;
		}
		if (trimmed.length > 500) {
			await this.sendText(msg.chatId, "⚠️ Alasan izin maksimal 500 karakter.");
			return;
		}
		const employee = await this.findEmployeeBySender(msg.senderId);
		if (!employee) {
			await this.sendText(
				msg.chatId,
				"⚠️ Nomor WhatsApp Anda belum terdaftar di data pegawai. Hubungi HRD/Admin terlebih dahulu.",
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
		);
	}
}
