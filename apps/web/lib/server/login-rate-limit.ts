import type { NextRequest } from "next/server";
import { ApiError } from "./api";
import { getRedisClient } from "./container";

const WINDOW_SECONDS = 15 * 60;
const MAX_ATTEMPTS = 5;
const MAX_ACCOUNT_ATTEMPTS = 10;
const SELF_CHECK_MAX_ATTEMPTS = 20;
const PUBLIC_SEARCH_MAX_ATTEMPTS = 60;

export function extractClientIp(request: NextRequest): string {
	const cfIp = request.headers.get("cf-connecting-ip")?.trim();
	if (cfIp) return cfIp;
	const realIp = request.headers.get("x-real-ip")?.trim();
	if (realIp) return realIp;
	const forwarded = request.headers.get("x-forwarded-for");
	if (forwarded) {
		const parts = forwarded
			.split(",")
			.map((p) => p.trim())
			.filter(Boolean);
		if (parts.length > 0) return parts[parts.length - 1]!;
	}
	return "unknown";
}

async function incrementBucket(
	redisKey: string,
	maxAttempts: number,
	message: string,
) {
	const redis = await getRedisClient();
	if (!redis) {
		if (process.env.NODE_ENV === "production")
			throw new ApiError(503, "Layanan belum siap");
		return;
	}
	const count = await redis.incr(redisKey);
	if (count === 1) await redis.expire(redisKey, WINDOW_SECONDS);
	if (count > maxAttempts) throw new ApiError(429, message);
}

export const loginRateLimiter = {
	async check(key: string, accountEmail?: string) {
		await incrementBucket(
			`auth:login:${key}`,
			MAX_ATTEMPTS,
			"Terlalu banyak percobaan login. Coba lagi nanti.",
		);
		if (accountEmail) {
			await incrementBucket(
				`auth:login:acct:${accountEmail.toLowerCase()}`,
				MAX_ACCOUNT_ATTEMPTS,
				"Terlalu banyak percobaan login pada akun ini. Coba lagi nanti.",
			);
		}
	},
	async reset(key: string, accountEmail?: string) {
		const redis = await getRedisClient();
		if (!redis) return;
		await redis.del(`auth:login:${key}`);
		if (accountEmail) {
			await redis.del(`auth:login:acct:${accountEmail.toLowerCase()}`);
		}
	},
};

export const selfCheckRateLimiter = {
	async check(key: string, employeeId?: number) {
		await incrementBucket(
			`public:self-check:${key}`,
			SELF_CHECK_MAX_ATTEMPTS,
			"Terlalu banyak percobaan verifikasi. Coba lagi dalam beberapa menit.",
		);
		if (employeeId) {
			await incrementBucket(
				`public:self-check:emp:${employeeId}`,
				SELF_CHECK_MAX_ATTEMPTS,
				"Terlalu banyak percobaan verifikasi untuk pegawai ini. Coba lagi nanti.",
			);
		}
	},
};

export const publicSearchRateLimiter = {
	async check(key: string) {
		await incrementBucket(
			`public:search:${key}`,
			PUBLIC_SEARCH_MAX_ATTEMPTS,
			"Terlalu banyak permintaan pencarian. Coba lagi nanti.",
		);
	},
};
