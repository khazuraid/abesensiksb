import { timingSafeEqual } from "node:crypto";
import * as schema from "@adms/database";
import { eq } from "drizzle-orm";
import { ApiError } from "./api";
import type { SettingsService } from "./services";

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
	if (trimmed.endsWith("@g.us") || trimmed.endsWith("@c.us")) return trimmed;
	const digits = normalizeWhatsappNumber(trimmed);
	return digits ? `${digits}@c.us` : "";
}

export interface WebOpenWaConfig {
	enabled: boolean;
	apiUrl: string;
	apiKey: string;
	webhookSecret: string;
	groupId: string;
	notifyLeave: boolean;
	antiBanEnabled: boolean;
	minDelaySec: number;
	maxDelaySec: number;
	checkNumberBeforeSend: boolean;
	simulateTyping: boolean;
}

const webOpenWaState = globalThis as typeof globalThis & {
	openWaWebSendChain?: Promise<unknown>;
};

export async function loadOpenWaConfig(
	settings: SettingsService,
): Promise<WebOpenWaConfig> {
	const [
		enabledRaw,
		urlRaw,
		apiKeyRaw,
		webhookSecretRaw,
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
		settings.get("OPENWA_API_KEY"),
		settings.get("OPENWA_WEBHOOK_SECRET"),
		settings.get("OPENWA_GROUP_ID"),
		settings.get("OPENWA_NOTIFY_LEAVE"),
		settings.get("OPENWA_ANTIBAN_ENABLED"),
		settings.get("OPENWA_ANTIBAN_MIN_DELAY_SEC"),
		settings.get("OPENWA_ANTIBAN_MAX_DELAY_SEC"),
		settings.get("OPENWA_ANTIBAN_CHECK_NUMBER"),
		settings.get("OPENWA_ANTIBAN_TYPING"),
	]);
	const apiUrl = (urlRaw || process.env.OPENWA_API_URL || "")
		.trim()
		.replace(/\/+$/, "");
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
		apiKey: (apiKeyRaw || process.env.OPENWA_API_KEY || "").trim(),
		webhookSecret: (
			webhookSecretRaw ||
			process.env.OPENWA_WEBHOOK_SECRET ||
			""
		).trim(),
		groupId: (groupIdRaw || process.env.OPENWA_GROUP_ID || "").trim(),
		notifyLeave: notifyLeaveRaw !== "false",
		antiBanEnabled: antiBanRaw !== "false",
		minDelaySec,
		maxDelaySec,
		checkNumberBeforeSend: checkNumRaw !== "false",
		simulateTyping: typingRaw !== "false",
	};
}

async function sendTextWithAntiBan(
	cfg: WebOpenWaConfig,
	to: string,
	content: string,
) {
	const chatId = formatWhatsAppChatId(to);
	if (!chatId) return;
	const run = async () => {
		if (cfg.antiBanEnabled) {
			if (cfg.checkNumberBeforeSend && chatId.endsWith("@c.us")) {
				try {
					const status = await openWaCall<{
						response?: { numberExists?: boolean; canReceiveMessage?: boolean };
						numberExists?: boolean;
						canReceiveMessage?: boolean;
					}>(cfg, "checkNumberStatus", { contactId: chatId });
					const info = status?.response ?? status;
					if (
						info &&
						(info.numberExists === false || info.canReceiveMessage === false)
					) {
						return;
					}
				} catch {
					// Continue if OpenWA instance doesn't expose checkNumberStatus
				}
			}
			const minMs = cfg.minDelaySec * 1000;
			const maxMs = cfg.maxDelaySec * 1000;
			const delayMs = minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
			await new Promise((resolve) => setTimeout(resolve, delayMs));
			if (cfg.simulateTyping) {
				await openWaCall(cfg, "simulateTyping", { to: chatId, on: true }).catch(
					() => undefined,
				);
				await new Promise((resolve) =>
					setTimeout(resolve, 1500 + Math.floor(Math.random() * 1500)),
				);
			}
		}
		await openWaCall(cfg, "sendText", { to: chatId, content });
		if (cfg.antiBanEnabled && cfg.simulateTyping) {
			await openWaCall(cfg, "simulateTyping", { to: chatId, on: false }).catch(
				() => undefined,
			);
		}
	};
	const chain = webOpenWaState.openWaWebSendChain ?? Promise.resolve();
	const next = chain.then(run, run);
	webOpenWaState.openWaWebSendChain = next.catch(() => undefined);
	return next;
}

function validateOpenWaUrl(apiUrl: string) {
	let parsed: URL;
	try {
		parsed = new URL(apiUrl);
	} catch {
		throw new ApiError(400, "URL OpenWA API tidak valid");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ApiError(400, "URL OpenWA API harus menggunakan http atau https");
	}
	return parsed.toString().replace(/\/+$/, "");
}

async function openWaCall<T = unknown>(
	cfg: WebOpenWaConfig,
	endpoint: string,
	args: Record<string, unknown> = {},
): Promise<T> {
	const base = validateOpenWaUrl(cfg.apiUrl);
	const response = await fetch(`${base}/${endpoint}`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(cfg.apiKey ? { api_key: cfg.apiKey } : {}),
		},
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

export async function getOpenWaStatus(settings: SettingsService) {
	const cfg = await loadOpenWaConfig(settings);
	if (!cfg.apiUrl) {
		return {
			configured: false,
			enabled: false,
			connected: false,
			hostNumber: null,
			message: "URL OpenWA API belum dikonfigurasi",
		};
	}
	try {
		const [connRes, hostRes] = await Promise.all([
			openWaCall<{ response?: boolean } | boolean>(cfg, "isConnected"),
			openWaCall<{ response?: string } | string>(cfg, "getHostNumber").catch(
				() => null,
			),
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
	await openWaCall(cfg, "sendText", { to: chatId, content });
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
