import { createHmac } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import jwt from "jsonwebtoken";

export type SocketUser = { userId: number; role: string };

export function authorizeSocket(
	token: string | undefined,
	secret: string,
): SocketUser {
	if (!token) throw new Error("Unauthorized");
	try {
		const payload = jwt.verify(token, secret, {
			audience: "worker-socket",
		}) as {
			sub?: number | string;
			userId?: number;
			role?: string;
		};
		const userId = Number(payload.userId ?? payload.sub);
		if (!Number.isInteger(userId) || !payload.role) throw new Error();
		return { userId, role: payload.role };
	} catch {
		throw new Error("Unauthorized");
	}
}

export function webhookHeaders(
	timestamp: string,
	secret: string | null,
	body: string,
) {
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
		"x-adms-timestamp": timestamp,
	};
	if (secret) {
		headers["x-adms-signature"] = `sha256=${createHmac("sha256", secret)
			.update(`${timestamp}.${body}`)
			.digest("hex")}`;
	}
	return headers;
}

export function isPrivateOrReservedIp(ip: string): boolean {
	const normalized = ip.replace(/^\[|\]$/g, "").toLowerCase();
	const version = isIP(normalized);
	if (version === 4) {
		const parts = normalized.split(".").map(Number);
		const [a = 0, b = 0] = parts;
		if (a === 0 || a === 10 || a === 127) return true;
		if (a === 169 && b === 254) return true;
		if (a === 172 && b >= 16 && b <= 31) return true;
		if (a === 192 && b === 168) return true;
		if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
		if (a >= 224) return true; // Multicast & reserved
		return false;
	}
	if (version === 6) {
		if (normalized === "::" || normalized === "::1") return true;
		if (normalized.startsWith("::ffff:")) {
			return isPrivateOrReservedIp(normalized.slice(7));
		}
		if (
			normalized.startsWith("fc") ||
			normalized.startsWith("fd") ||
			normalized.startsWith("fe8") ||
			normalized.startsWith("fe9") ||
			normalized.startsWith("fea") ||
			normalized.startsWith("feb") ||
			normalized.startsWith("ff")
		) {
			return true;
		}
		return false;
	}
	return true;
}

export function isSafeWebhookUrl(urlString: string): boolean {
	try {
		const parsed = new URL(urlString);
		if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
			return false;
		const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
		if (
			!hostname ||
			hostname === "localhost" ||
			hostname.endsWith(".localhost") ||
			hostname.endsWith(".internal") ||
			hostname.endsWith(".local")
		) {
			return false;
		}
		if (isIP(hostname) !== 0) {
			return !isPrivateOrReservedIp(hostname);
		}
		// Reject single-label internal Docker/container service names
		if (!hostname.includes(".")) return false;
		return true;
	} catch {
		return false;
	}
}

export async function assertSafeWebhookTarget(
	urlString: string,
): Promise<void> {
	if (!isSafeWebhookUrl(urlString)) {
		throw new Error(`Blocked unsafe webhook URL: ${urlString}`);
	}
	const parsed = new URL(urlString);
	const hostname = parsed.hostname.replace(/^\[|\]$/g, "");
	if (isIP(hostname) !== 0) return;
	const records = await lookup(hostname, { all: true });
	if (!records.length) {
		throw new Error(`Webhook host could not be resolved: ${hostname}`);
	}
	for (const record of records) {
		if (isPrivateOrReservedIp(record.address)) {
			throw new Error(
				`Blocked webhook target resolving to private IP: ${hostname}`,
			);
		}
	}
}
