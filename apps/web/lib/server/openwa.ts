import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import * as schema from "@adms/database";
import { eq } from "drizzle-orm";
import { ApiError } from "./api";
import type { SettingsService } from "./services";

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
	)
		return trimmed;
	const digits = normalizeWhatsappNumber(trimmed);
	return digits ? `${digits}@c.us` : "";
}

export function normalizeOpenWaEndpoint(
	rawUrl: string,
	configuredSessionId = "",
): { baseUrl: string; sessionId: string } {
	const trimmed = rawUrl.trim().replace(/\/+$/, "");
	if (!trimmed) return { baseUrl: "", sessionId: configuredSessionId.trim() };
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new ApiError(400, "URL OpenWA API tidak valid");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ApiError(400, "URL OpenWA API harus menggunakan http atau https");
	}
	const sessionMatch = parsed.pathname.match(/\/api\/sessions\/([^/]+)/i);
	const extractedSession = sessionMatch?.[1]
		? decodeURIComponent(sessionMatch[1])
		: "";
	const cleanPath = parsed.pathname
		.replace(/\/api\/sessions\/.*$/i, "")
		.replace(/\/api\/?$/i, "")
		.replace(/\/+$/, "");
	const baseUrl = `${parsed.origin}${cleanPath}`;
	return {
		baseUrl,
		sessionId: configuredSessionId.trim() || extractedSession,
	};
}

export interface WebOpenWaConfig {
	enabled: boolean;
	apiUrl: string;
	sessionId: string;
	apiKey: string;
	webhookSecret: string;
	webhookUrl: string;
	groupId: string;
	notifyLeave: boolean;
	antiBanEnabled: boolean;
	minDelaySec: number;
	maxDelaySec: number;
	checkNumberBeforeSend: boolean;
	simulateTyping: boolean;
}

export interface OpenWaSessionInfo {
	id: string;
	name: string | null;
	status: string;
	phoneNumber: string | null;
}

export interface OpenWaWebhookInfo {
	id: string;
	url: string;
	events: string[];
	active: boolean;
}

export interface OpenWaWebhookSyncResult {
	synced: boolean;
	mode: "gateway" | "legacy";
	action?: "created" | "updated" | "unchanged";
	webhookId?: string | null;
	webhookUrl?: string | null;
	sessionId?: string | null;
	secretGenerated?: boolean;
	message: string;
}

const webOpenWaState = globalThis as typeof globalThis & {
	openWaWebSendChain?: Promise<unknown>;
	openWaPresenceUnsupported?: Set<string>;
};

export async function loadOpenWaConfig(
	settings: SettingsService,
): Promise<WebOpenWaConfig> {
	const [
		enabledRaw,
		urlRaw,
		sessionIdRaw,
		apiKeyRaw,
		webhookSecretRaw,
		webhookUrlRaw,
		groupIdRaw,
		notifyLeaveRaw,
		antiBanRaw,
		minDelayRaw,
		maxDelayRaw,
		checkNumRaw,
		typingRaw,
	] = await Promise.all([
		settings.get("OPENWA_ENABLED"),
		settings.get("OPENWA_API_URL"),
		settings.get("OPENWA_SESSION_ID"),
		settings.get("OPENWA_API_KEY"),
		settings.get("OPENWA_WEBHOOK_SECRET"),
		settings.get("OPENWA_WEBHOOK_URL"),
		settings.get("OPENWA_GROUP_ID"),
		settings.get("OPENWA_NOTIFY_LEAVE"),
		settings.get("OPENWA_ANTIBAN_ENABLED"),
		settings.get("OPENWA_ANTIBAN_MIN_DELAY_SEC"),
		settings.get("OPENWA_ANTIBAN_MAX_DELAY_SEC"),
		settings.get("OPENWA_ANTIBAN_CHECK_NUMBER"),
		settings.get("OPENWA_ANTIBAN_TYPING"),
	]);
	const rawUrl = (urlRaw || process.env.OPENWA_API_URL || "").trim();
	const rawSessionId = (
		sessionIdRaw ||
		process.env.OPENWA_SESSION_ID ||
		""
	).trim();
	let apiUrl = "";
	let sessionId = rawSessionId;
	if (rawUrl) {
		try {
			const normalized = normalizeOpenWaEndpoint(rawUrl, rawSessionId);
			apiUrl = normalized.baseUrl;
			sessionId = normalized.sessionId;
		} catch {
			apiUrl = rawUrl.replace(/\/+$/, "");
		}
	}
	const enabledFlag = (enabledRaw || process.env.OPENWA_ENABLED || "").trim();
	const enabled =
		(enabledFlag === "true" || (enabledFlag === "" && Boolean(apiUrl))) &&
		Boolean(apiUrl);
	const minDelaySec = Math.min(
		120,
		Math.max(1, Number.parseInt(minDelayRaw || "4", 10) || 4),
	);
	const maxDelaySec = Math.max(
		minDelaySec,
		Math.min(300, Number.parseInt(maxDelayRaw || "12", 10) || 12),
	);
	return {
		enabled,
		apiUrl,
		sessionId,
		apiKey: (apiKeyRaw || process.env.OPENWA_API_KEY || "").trim(),
		webhookSecret: (
			webhookSecretRaw ||
			process.env.OPENWA_WEBHOOK_SECRET ||
			""
		).trim(),
		webhookUrl: (webhookUrlRaw || process.env.OPENWA_WEBHOOK_URL || "").trim(),
		groupId: (groupIdRaw || process.env.OPENWA_GROUP_ID || "").trim(),
		notifyLeave: notifyLeaveRaw !== "false",
		antiBanEnabled: antiBanRaw !== "false",
		minDelaySec,
		maxDelaySec,
		checkNumberBeforeSend: checkNumRaw !== "false",
		simulateTyping: typingRaw !== "false",
	};
}

function buildHeaders(cfg: WebOpenWaConfig, includeJson = true) {
	return {
		...(includeJson ? { "Content-Type": "application/json" } : {}),
		...(cfg.apiKey ? { "X-API-Key": cfg.apiKey, api_key: cfg.apiKey } : {}),
	};
}

function parseSessionItem(item: unknown): OpenWaSessionInfo | null {
	if (!item || typeof item !== "object") return null;
	const row = item as Record<string, unknown>;
	const id =
		(typeof row.id === "string" && row.id) ||
		(typeof row.sessionId === "string" && row.sessionId) ||
		"";
	if (!id) return null;
	const me =
		row.me && typeof row.me === "object"
			? (row.me as Record<string, unknown>)
			: null;
	const phoneNumber =
		(typeof row.phoneNumber === "string" && row.phoneNumber) ||
		(typeof row.phone === "string" && row.phone) ||
		(typeof me?.id === "string" && me.id) ||
		(typeof me?.user === "string" && me.user) ||
		null;
	return {
		id,
		name: typeof row.name === "string" ? row.name : null,
		status: String(row.status ?? "unknown").toLowerCase(),
		phoneNumber,
	};
}

export function extractSessionsList(payload: unknown): OpenWaSessionInfo[] {
	const rawList = Array.isArray(payload)
		? payload
		: payload && typeof payload === "object"
			? Array.isArray((payload as { data?: unknown }).data)
				? (payload as { data: unknown[] }).data
				: Array.isArray((payload as { sessions?: unknown }).sessions)
					? (payload as { sessions: unknown[] }).sessions
					: [payload]
			: [];
	return rawList
		.map(parseSessionItem)
		.filter((item): item is OpenWaSessionInfo => Boolean(item));
}

export function resolveOpenWaWebhookUrl(
	configuredUrl?: string | null,
	fallbackOrigin?: string | null,
): string {
	const raw = (
		configuredUrl ||
		process.env.OPENWA_WEBHOOK_URL ||
		process.env.WEB_PUBLIC_URL ||
		process.env.NEXT_PUBLIC_APP_URL ||
		fallbackOrigin ||
		""
	).trim();
	if (!raw) return "";
	try {
		const parsed = new URL(raw);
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

export function extractWebhooksList(payload: unknown): OpenWaWebhookInfo[] {
	const rawList = Array.isArray(payload)
		? payload
		: payload && typeof payload === "object"
			? Array.isArray((payload as { data?: unknown }).data)
				? (payload as { data: unknown[] }).data
				: Array.isArray((payload as { webhooks?: unknown }).webhooks)
					? (payload as { webhooks: unknown[] }).webhooks
					: []
			: [];
	return rawList
		.filter((item): item is Record<string, unknown> =>
			Boolean(item && typeof item === "object"),
		)
		.map((row) => ({
			id:
				(typeof row.id === "string" && row.id) ||
				(typeof row.webhookId === "string" && row.webhookId) ||
				"",
			url: typeof row.url === "string" ? row.url.trim() : "",
			events: Array.isArray(row.events)
				? row.events.filter((e): e is string => typeof e === "string")
				: [],
			active: row.isActive !== false && row.active !== false,
		}))
		.filter((item) => Boolean(item.id && item.url));
}

function isMatchingWebhookUrl(existingUrl: string, targetUrl: string): boolean {
	const norm = (value: string) => value.trim().replace(/\/+$/, "");
	if (norm(existingUrl) === norm(targetUrl)) return true;
	try {
		const a = new URL(existingUrl);
		const b = new URL(targetUrl);
		const aPath = a.pathname.replace(/\/+$/, "");
		const bPath = b.pathname.replace(/\/+$/, "");
		return (
			a.host.toLowerCase() === b.host.toLowerCase() &&
			aPath === bPath &&
			(aPath.endsWith("/webhooks/openwa") ||
				aPath.endsWith("/api/webhooks/openwa"))
		);
	} catch {
		return false;
	}
}

async function listGatewayWebhooks(
	cfg: WebOpenWaConfig,
	baseUrl: string,
	sessionId: string,
): Promise<{ supported: boolean; webhooks: OpenWaWebhookInfo[] }> {
	const res = await fetch(
		`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}/webhooks`,
		{
			method: "GET",
			headers: buildHeaders(cfg, false),
			signal: AbortSignal.timeout(12_000),
		},
	);
	if (res.status === 404) {
		return { supported: false, webhooks: [] };
	}
	if (!res.ok) {
		return { supported: true, webhooks: [] };
	}
	const json = await res.json().catch(() => null);
	return { supported: true, webhooks: extractWebhooksList(json) };
}

export async function syncOpenWaWebhook(
	settings: SettingsService,
	options: { requestOrigin?: string; overrideUrl?: string } = {},
): Promise<OpenWaWebhookSyncResult> {
	const cfg = await loadOpenWaConfig(settings);
	if (!cfg.apiUrl) {
		return {
			synced: false,
			mode: "gateway",
			message: "URL OpenWA API belum dikonfigurasi",
		};
	}
	const resolved = await resolveGatewaySession(cfg);
	if (resolved.mode === "legacy") {
		return {
			synced: true,
			mode: "legacy",
			action: "unchanged",
			message:
				"OpenWA Easy API legacy memakai env WA_WEBHOOK (otomatis via Docker Compose).",
		};
	}
	if (!resolved.sessionId) {
		return {
			synced: false,
			mode: "gateway",
			message:
				"Belum ada sesi WhatsApp di OpenWA. Buat & scan QR sesi terlebih dahulu lalu sinkronkan webhook.",
		};
	}

	const webhookUrl = resolveOpenWaWebhookUrl(
		options.overrideUrl ?? cfg.webhookUrl,
		options.requestOrigin,
	);
	if (!webhookUrl) {
		return {
			synced: false,
			mode: "gateway",
			sessionId: resolved.sessionId,
			message:
				"URL webhook aplikasi belum dapat dideteksi. Isi kolom URL Webhook Aplikasi (mis. https://domain-anda.com/api/webhooks/openwa).",
		};
	}

	let webhookSecret = cfg.webhookSecret;
	let secretGenerated = false;
	if (!webhookSecret) {
		webhookSecret = randomBytes(24).toString("hex");
		secretGenerated = true;
		await settings.setBulk({ OPENWA_WEBHOOK_SECRET: webhookSecret });
	}
	if (!cfg.webhookUrl || options.overrideUrl) {
		await settings.setBulk({ OPENWA_WEBHOOK_URL: webhookUrl });
	}

	const desiredEvents = ["message.received"];
	const payload = {
		url: webhookUrl,
		events: desiredEvents,
		secret: webhookSecret,
	};

	const existingList = await listGatewayWebhooks(
		cfg,
		resolved.baseUrl,
		resolved.sessionId,
	);
	if (!existingList.supported) {
		return {
			synced: false,
			mode: "gateway",
			sessionId: resolved.sessionId,
			webhookUrl,
			secretGenerated,
			message:
				"Server OpenWA ini tidak menyediakan endpoint /api/sessions/:id/webhooks.",
		};
	}

	const existing = existingList.webhooks.find((w) =>
		isMatchingWebhookUrl(w.url, webhookUrl),
	);
	const webhooksEndpoint = `${resolved.baseUrl}/api/sessions/${encodeURIComponent(resolved.sessionId)}/webhooks`;

	if (existing) {
		const updateUrl = `${webhooksEndpoint}/${encodeURIComponent(existing.id)}`;
		let updateRes = await fetch(updateUrl, {
			method: "PUT",
			headers: buildHeaders(cfg, true),
			body: JSON.stringify(payload),
			signal: AbortSignal.timeout(12_000),
		});
		if (updateRes.status === 404 || updateRes.status === 405) {
			updateRes = await fetch(updateUrl, {
				method: "PATCH",
				headers: buildHeaders(cfg, true),
				body: JSON.stringify(payload),
				signal: AbortSignal.timeout(12_000),
			});
		}
		if (updateRes.ok) {
			return {
				synced: true,
				mode: "gateway",
				action: "updated",
				webhookId: existing.id,
				webhookUrl,
				sessionId: resolved.sessionId,
				secretGenerated,
				message: `Webhook OpenWA otomatis diperbarui ke ${webhookUrl}`,
			};
		}
		// Fallback: delete and recreate if server does not support PUT/PATCH
		const delRes = await fetch(updateUrl, {
			method: "DELETE",
			headers: buildHeaders(cfg, false),
			signal: AbortSignal.timeout(12_000),
		}).catch(() => null);
		if (!delRes?.ok) {
			const detail = await updateRes.text().catch(() => "");
			return {
				synced: false,
				mode: "gateway",
				webhookId: existing.id,
				webhookUrl,
				sessionId: resolved.sessionId,
				secretGenerated,
				message: `Gagal memperbarui webhook OpenWA (HTTP ${updateRes.status})${detail ? `: ${detail.slice(0, 120)}` : ""}`,
			};
		}
	}

	const createRes = await fetch(webhooksEndpoint, {
		method: "POST",
		headers: buildHeaders(cfg, true),
		body: JSON.stringify(payload),
		signal: AbortSignal.timeout(12_000),
	});
	if (!createRes.ok) {
		const detail = await createRes.text().catch(() => "");
		return {
			synced: false,
			mode: "gateway",
			webhookUrl,
			sessionId: resolved.sessionId,
			secretGenerated,
			message: `Gagal mendaftarkan webhook OpenWA (HTTP ${createRes.status})${detail ? `: ${detail.slice(0, 120)}` : ""}`,
		};
	}
	const createdJson = (await createRes.json().catch(() => null)) as {
		id?: string;
		data?: { id?: string };
	} | null;
	const createdId = createdJson?.data?.id ?? createdJson?.id ?? null;

	return {
		synced: true,
		mode: "gateway",
		action: existing ? "updated" : "created",
		webhookId: createdId,
		webhookUrl,
		sessionId: resolved.sessionId,
		secretGenerated,
		message: `Webhook OpenWA otomatis terdaftar ke ${webhookUrl}`,
	};
}

function isSessionConnectedStatus(status: string): boolean {
	const s = status.toLowerCase();
	return s === "ready" || s === "connected" || s === "working" || s === "open";
}

async function fetchGatewaySessions(cfg: WebOpenWaConfig): Promise<{
	supported: boolean;
	sessions: OpenWaSessionInfo[];
	error?: string;
	status?: number;
}> {
	const { baseUrl } = normalizeOpenWaEndpoint(cfg.apiUrl, cfg.sessionId);
	const response = await fetch(`${baseUrl}/api/sessions`, {
		method: "GET",
		headers: buildHeaders(cfg, false),
		signal: AbortSignal.timeout(15_000),
	});
	if (response.status === 404) {
		return { supported: false, sessions: [], status: 404 };
	}
	const text = await response.text();
	let json: unknown;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = null;
	}
	if (!response.ok) {
		const rawMsg =
			json &&
			typeof json === "object" &&
			"message" in json &&
			typeof (json as { message?: unknown }).message === "string"
				? (json as { message: string }).message
				: "";
		const msg = rawMsg || `OpenWA API error (HTTP ${response.status})`;
		return {
			supported: true,
			sessions: [],
			error: msg,
			status: response.status,
		};
	}
	return {
		supported: true,
		sessions: extractSessionsList(json),
		status: response.status,
	};
}

async function resolveGatewaySession(cfg: WebOpenWaConfig): Promise<{
	mode: "gateway" | "legacy";
	baseUrl: string;
	sessionId: string;
	session?: OpenWaSessionInfo;
	sessions: OpenWaSessionInfo[];
}> {
	const { baseUrl, sessionId } = normalizeOpenWaEndpoint(
		cfg.apiUrl,
		cfg.sessionId,
	);
	if (sessionId) {
		const res = await fetch(
			`${baseUrl}/api/sessions/${encodeURIComponent(sessionId)}`,
			{
				method: "GET",
				headers: buildHeaders(cfg, false),
				signal: AbortSignal.timeout(15_000),
			},
		);
		if (res.ok) {
			const json = await res.json().catch(() => null);
			const parsed =
				parseSessionItem(
					json && typeof json === "object" && "data" in json
						? (json as { data: unknown }).data
						: json,
				) ?? undefined;
			return {
				mode: "gateway",
				baseUrl,
				sessionId,
				session: parsed,
				sessions: parsed ? [parsed] : [],
			};
		}
		if (res.status === 401 || res.status === 403) {
			throw new ApiError(
				502,
				`API Key OpenWA ditolak (HTTP ${res.status}). Pastikan X-API-Key valid dan memiliki role operator/admin.`,
			);
		}
		if (res.status !== 404) {
			throw new ApiError(502, `OpenWA API error (HTTP ${res.status})`);
		}
		// Session ID may be a session name, wrong UUID, or server may be legacy; check /api/sessions
		const list = await fetchGatewaySessions(cfg);
		if (list.supported) {
			if (list.error) throw new ApiError(502, list.error);
			const matched = list.sessions.find(
				(s) =>
					s.id === sessionId ||
					(s.name !== null && s.name.toLowerCase() === sessionId.toLowerCase()),
			);
			if (matched) {
				return {
					mode: "gateway",
					baseUrl,
					sessionId: matched.id,
					session: matched,
					sessions: list.sessions,
				};
			}
			throw new ApiError(
				404,
				`Session "${sessionId}" tidak ditemukan di server OpenWA. Kosongkan Session ID untuk auto-detect atau pilih dari daftar sesi aktif.`,
			);
		}
		return { mode: "legacy", baseUrl, sessionId: "", sessions: [] };
	}

	const list = await fetchGatewaySessions(cfg);
	if (!list.supported) {
		return { mode: "legacy", baseUrl, sessionId: "", sessions: [] };
	}
	if (list.error) {
		throw new ApiError(502, list.error);
	}
	const ready =
		list.sessions.find((s) => isSessionConnectedStatus(s.status)) ??
		list.sessions[0];
	return {
		mode: "gateway",
		baseUrl,
		sessionId: ready?.id ?? "",
		session: ready,
		sessions: list.sessions,
	};
}

async function legacyOpenWaCall<T = unknown>(
	cfg: WebOpenWaConfig,
	baseUrl: string,
	endpoint: string,
	args: Record<string, unknown> = {},
): Promise<T> {
	const response = await fetch(`${baseUrl}/${endpoint}`, {
		method: "POST",
		headers: buildHeaders(cfg, true),
		body: JSON.stringify({ args }),
		signal: AbortSignal.timeout(15_000),
	});
	const text = await response.text();
	let json: unknown;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {
		json = { raw: text };
	}
	if (!response.ok) {
		throw new ApiError(
			502,
			`OpenWA API error (HTTP ${response.status})`,
			typeof json === "object" ? json : undefined,
		);
	}
	return json as T;
}

async function sendTextRaw(
	cfg: WebOpenWaConfig,
	chatId: string,
	content: string,
	options: { antiBan?: boolean } = {},
) {
	const resolved = await resolveGatewaySession(cfg);
	if (resolved.mode === "gateway") {
		if (!resolved.sessionId) {
			throw new ApiError(
				400,
				"Belum ada sesi WhatsApp di server OpenWA. Buat & scan QR sesi terlebih dahulu di dashboard OpenWA.",
			);
		}
		if (options.antiBan && cfg.antiBanEnabled) {
			if (cfg.checkNumberBeforeSend && chatId.endsWith("@c.us")) {
				const digits = normalizeWhatsappNumber(chatId);
				if (digits) {
					const checkRes = await fetch(
						`${resolved.baseUrl}/api/sessions/${encodeURIComponent(resolved.sessionId)}/contacts/check/${digits}`,
						{
							method: "GET",
							headers: buildHeaders(cfg, false),
							signal: AbortSignal.timeout(10_000),
						},
					).catch(() => null);
					if (checkRes?.ok) {
						const info = (await checkRes.json().catch(() => null)) as {
							exists?: boolean;
							numberExists?: boolean;
							isRegistered?: boolean;
							data?: { exists?: boolean; isRegistered?: boolean };
						} | null;
						const payload = info?.data ?? info;
						if (
							payload &&
							(payload.exists === false ||
								payload.isRegistered === false ||
								(info as { numberExists?: boolean })?.numberExists === false)
						) {
							return;
						}
					}
				}
			}
			const minMs = cfg.minDelaySec * 1000;
			const maxMs = cfg.maxDelaySec * 1000;
			const delayMs = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
			await new Promise((resolve) => setTimeout(resolve, delayMs));
			if (cfg.simulateTyping) {
				const unsupported =
					webOpenWaState.openWaPresenceUnsupported ?? new Set<string>();
				webOpenWaState.openWaPresenceUnsupported = unsupported;
				if (!unsupported.has(resolved.baseUrl)) {
					const presenceRes = await fetch(
						`${resolved.baseUrl}/api/sessions/${encodeURIComponent(resolved.sessionId)}/chats/${encodeURIComponent(chatId)}/presence`,
						{
							method: "POST",
							headers: buildHeaders(cfg, true),
							body: JSON.stringify({ state: "typing" }),
							signal: AbortSignal.timeout(8_000),
						},
					).catch(() => null);
					if (presenceRes?.status === 404) {
						unsupported.add(resolved.baseUrl);
					}
				}
				await new Promise((resolve) =>
					setTimeout(resolve, 1500 + Math.floor(Math.random() * 1500)),
				);
			}
		}

		const response = await fetch(
			`${resolved.baseUrl}/api/sessions/${encodeURIComponent(resolved.sessionId)}/messages/send-text`,
			{
				method: "POST",
				headers: buildHeaders(cfg, true),
				body: JSON.stringify({ chatId, text: content }),
				signal: AbortSignal.timeout(15_000),
			},
		);
		if (
			options.antiBan &&
			cfg.antiBanEnabled &&
			cfg.simulateTyping &&
			!webOpenWaState.openWaPresenceUnsupported?.has(resolved.baseUrl)
		) {
			await fetch(
				`${resolved.baseUrl}/api/sessions/${encodeURIComponent(resolved.sessionId)}/chats/${encodeURIComponent(chatId)}/presence`,
				{
					method: "POST",
					headers: buildHeaders(cfg, true),
					body: JSON.stringify({ state: "paused" }),
					signal: AbortSignal.timeout(8_000),
				},
			).catch(() => undefined);
		}
		if (!response.ok) {
			const detail = await response.text().catch(() => "");
			let parsedMessage = "";
			try {
				const errJson = JSON.parse(detail) as { message?: string };
				if (typeof errJson?.message === "string")
					parsedMessage = errJson.message;
			} catch {
				parsedMessage = detail.slice(0, 160);
			}
			throw new ApiError(
				502,
				`OpenWA API error (HTTP ${response.status})${parsedMessage ? `: ${parsedMessage}` : ""}`,
			);
		}
		return;
	}

	// Legacy @open-wa/wa-automate Easy API fallback
	if (options.antiBan && cfg.antiBanEnabled) {
		if (cfg.checkNumberBeforeSend && chatId.endsWith("@c.us")) {
			try {
				const status = await legacyOpenWaCall<{
					response?: { numberExists?: boolean; canReceiveMessage?: boolean };
					numberExists?: boolean;
					canReceiveMessage?: boolean;
				}>(cfg, resolved.baseUrl, "checkNumberStatus", { contactId: chatId });
				const info = status?.response ?? status;
				if (
					info &&
					(info.numberExists === false || info.canReceiveMessage === false)
				) {
					return;
				}
			} catch {
				// Ignore unsupported checkNumberStatus
			}
		}
		const minMs = cfg.minDelaySec * 1000;
		const maxMs = cfg.maxDelaySec * 1000;
		const delayMs = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
		await new Promise((resolve) => setTimeout(resolve, delayMs));
		if (cfg.simulateTyping) {
			await legacyOpenWaCall(cfg, resolved.baseUrl, "simulateTyping", {
				to: chatId,
				on: true,
			}).catch(() => undefined);
			await new Promise((resolve) =>
				setTimeout(resolve, 1500 + Math.floor(Math.random() * 1500)),
			);
		}
	}
	await legacyOpenWaCall(cfg, resolved.baseUrl, "sendText", {
		to: chatId,
		content,
	});
	if (options.antiBan && cfg.antiBanEnabled && cfg.simulateTyping) {
		await legacyOpenWaCall(cfg, resolved.baseUrl, "simulateTyping", {
			to: chatId,
			on: false,
		}).catch(() => undefined);
	}
}

async function sendTextWithAntiBan(
	cfg: WebOpenWaConfig,
	to: string,
	content: string,
) {
	const chatId = formatWhatsAppChatId(to);
	if (!chatId) return;
	const run = () => sendTextRaw(cfg, chatId, content, { antiBan: true });
	const chain = webOpenWaState.openWaWebSendChain ?? Promise.resolve();
	const next = chain.then(run, run);
	webOpenWaState.openWaWebSendChain = next.catch(() => undefined);
	return next;
}

export async function getOpenWaStatus(
	settings: SettingsService,
	requestOrigin?: string,
) {
	const cfg = await loadOpenWaConfig(settings);
	if (!cfg.apiUrl) {
		return {
			configured: false,
			enabled: false,
			connected: false,
			hostNumber: null,
			sessionId: null,
			sessions: [] as OpenWaSessionInfo[],
			webhook: {
				registered: false,
				url: resolveOpenWaWebhookUrl(cfg.webhookUrl, requestOrigin) || null,
				count: 0,
			},
			message: "URL OpenWA API belum dikonfigurasi",
		};
	}
	try {
		const resolved = await resolveGatewaySession(cfg);
		if (resolved.mode === "gateway") {
			if (!resolved.session) {
				return {
					configured: true,
					enabled: cfg.enabled,
					connected: false,
					hostNumber: null,
					sessionId: null,
					sessions: resolved.sessions,
					webhook: {
						registered: false,
						url: resolveOpenWaWebhookUrl(cfg.webhookUrl, requestOrigin) || null,
						count: 0,
					},
					message:
						"Server OpenWA aktif, tetapi belum ada sesi WhatsApp. Buat sesi & scan QR di dashboard OpenWA terlebih dahulu.",
				};
			}
			const connected = isSessionConnectedStatus(resolved.session.status);
			const targetWebhookUrl = resolveOpenWaWebhookUrl(
				cfg.webhookUrl,
				requestOrigin,
			);
			const hookInfo = await listGatewayWebhooks(
				cfg,
				resolved.baseUrl,
				resolved.session.id,
			).catch(() => ({
				supported: false,
				webhooks: [] as OpenWaWebhookInfo[],
			}));
			const matchedHook = targetWebhookUrl
				? hookInfo.webhooks.find(
						(w) => w.active && isMatchingWebhookUrl(w.url, targetWebhookUrl),
					)
				: hookInfo.webhooks.find(
						(w) =>
							w.active &&
							(w.url.includes("/api/webhooks/openwa") ||
								w.url.includes("/webhooks/openwa")),
					);
			return {
				configured: true,
				enabled: cfg.enabled,
				connected,
				hostNumber: resolved.session.phoneNumber,
				sessionId: resolved.session.id,
				sessions: resolved.sessions,
				webhook: {
					registered: Boolean(matchedHook),
					url: matchedHook?.url ?? (targetWebhookUrl || null),
					count: hookInfo.webhooks.length,
				},
				message: connected
					? `Terhubung ke OpenWA (Sesi: ${resolved.session.name || resolved.session.id})`
					: `Sesi OpenWA berstatus "${resolved.session.status}" — silakan scan QR / start sesi di OpenWA.`,
			};
		}

		// Legacy Easy API
		const [connRes, hostRes] = await Promise.all([
			legacyOpenWaCall<{ response?: boolean } | boolean>(
				cfg,
				resolved.baseUrl,
				"isConnected",
			),
			legacyOpenWaCall<{ response?: string } | string>(
				cfg,
				resolved.baseUrl,
				"getHostNumber",
			).catch(() => null),
		]);
		const connected =
			typeof connRes === "boolean" ? connRes : Boolean(connRes?.response);
		const hostNumber =
			typeof hostRes === "string"
				? hostRes
				: typeof hostRes?.response === "string"
					? hostRes.response
					: null;
		return {
			configured: true,
			enabled: cfg.enabled,
			connected,
			hostNumber,
			sessionId: null,
			sessions: [] as OpenWaSessionInfo[],
			webhook: {
				registered: true,
				url: "WA_WEBHOOK (Docker Compose)",
				count: 1,
			},
			message: connected
				? "Terhubung ke OpenWA Easy API"
				: "OpenWA berjalan tetapi sesi WhatsApp belum terhubung (scan QR)",
		};
	} catch (error) {
		return {
			configured: true,
			enabled: cfg.enabled,
			connected: false,
			hostNumber: null,
			sessionId: cfg.sessionId || null,
			sessions: [] as OpenWaSessionInfo[],
			webhook: {
				registered: false,
				url: resolveOpenWaWebhookUrl(cfg.webhookUrl, requestOrigin) || null,
				count: 0,
			},
			message:
				error instanceof Error
					? error.message
					: "Tidak dapat menghubungi server OpenWA",
		};
	}
}

export async function sendOpenWaTestMessage(
	settings: SettingsService,
	target: string,
	customMessage?: string,
) {
	const cfg = await loadOpenWaConfig(settings);
	if (!cfg.apiUrl) {
		throw new ApiError(400, "URL OpenWA API belum dikonfigurasi");
	}
	const chatId = formatWhatsAppChatId(target);
	if (!chatId) {
		throw new ApiError(400, "Nomor WhatsApp atau ID Grup tujuan tidak valid");
	}
	const content =
		customMessage?.trim() ||
		"✅ *Tes Koneksi OpenWA Berhasil*\nSistem ADMS Presensi telah terhubung dengan layanan WhatsApp OpenWA.";
	await sendTextRaw(cfg, chatId, content, { antiBan: false });
	return { success: true, to: chatId };
}

const LEAVE_LABELS: Record<string, string> = {
	ANNUAL: "Cuti Tahunan",
	SICK: "Sakit",
	PERMISSION: "Izin",
	MATERNITY: "Cuti Melahirkan",
	OTHER: "Lainnya",
};

export async function notifyOpenWaLeaveCreated(
	settings: SettingsService,
	leave: {
		employeeId: number;
		type: string;
		startDate: string;
		endDate: string;
		reason?: string | null;
	},
) {
	try {
		const cfg = await loadOpenWaConfig(settings);
		if (!cfg.enabled || !cfg.notifyLeave || !cfg.groupId) return;
		const [emp] = await schema.db
			.select({
				name: schema.employees.name,
				employeeCode: schema.employees.employeeCode,
			})
			.from(schema.employees)
			.where(eq(schema.employees.id, leave.employeeId))
			.limit(1);
		if (!emp) return;
		const typeLabel = LEAVE_LABELS[leave.type] ?? leave.type;
		await sendTextWithAntiBan(
			cfg,
			cfg.groupId,
			`📨 *Pengajuan ${typeLabel} Baru*\n━━━━━━━━━━━━━━━━━━━━\n👤 *${emp.name}* (${emp.employeeCode})\n📅 ${leave.startDate} s/d ${leave.endDate}\n📝 ${leave.reason || "-"}\n⏳ Status: Menunggu Persetujuan`,
		);
	} catch (error) {
		console.warn("[openwa] notifyOpenWaLeaveCreated failed:", error);
	}
}

export async function notifyOpenWaLeaveReviewed(
	settings: SettingsService,
	leave: {
		employeeId: number;
		type: string;
		startDate: string;
		endDate: string;
	},
	status: "APPROVED" | "REJECTED",
	rejectionReason?: string,
) {
	try {
		const cfg = await loadOpenWaConfig(settings);
		if (!cfg.enabled || !cfg.notifyLeave) return;
		const [emp] = await schema.db
			.select({
				name: schema.employees.name,
				whatsappPhone: schema.employees.whatsappPhone,
			})
			.from(schema.employees)
			.where(eq(schema.employees.id, leave.employeeId))
			.limit(1);
		if (!emp) return;
		const typeLabel = LEAVE_LABELS[leave.type] ?? leave.type;
		const icon = status === "APPROVED" ? "✅" : "❌";
		const statusText = status === "APPROVED" ? "DISETUJUI" : "DITOLAK";
		const reasonLine =
			status === "REJECTED" && rejectionReason
				? `\n📝 Alasan: ${rejectionReason}`
				: "";
		if (emp.whatsappPhone) {
			await sendTextWithAntiBan(
				cfg,
				emp.whatsappPhone,
				`${icon} *Status Pengajuan ${typeLabel}*\nHalo *${emp.name}*,\nPengajuan ${typeLabel} Anda (${leave.startDate} s/d ${leave.endDate}) telah *${statusText}*.${reasonLine}`,
			);
		}
	} catch (error) {
		console.warn("[openwa] notifyOpenWaLeaveReviewed failed:", error);
	}
}

export function verifySecretConstantTime(
	expected: string,
	provided: string | null,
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
	signatureHeader: string | null,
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
