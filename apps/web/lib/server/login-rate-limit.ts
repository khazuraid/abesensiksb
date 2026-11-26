import { ApiError } from "./api";
import { getRedisClient } from "./container";

const WINDOW_SECONDS = 15 * 60;
const MAX_ATTEMPTS = 5;
const SELF_CHECK_MAX_ATTEMPTS = 20;

export const loginRateLimiter = {
	async check(key: string) {
		const redis = await getRedisClient();
		if (!redis) {
			if (process.env.NODE_ENV === "production")
				throw new ApiError(503, "Layanan autentikasi belum siap");
			return;
		}
		const count = await redis.incr(`auth:login:${key}`);
		if (count === 1) await redis.expire(`auth:login:${key}`, WINDOW_SECONDS);
		if (count > MAX_ATTEMPTS)
			throw new ApiError(
				429,
				"Terlalu banyak percobaan login. Coba lagi nanti.",
			);
	},
	async reset(key: string) {
		const redis = await getRedisClient();
		if (redis) await redis.del(`auth:login:${key}`);
	},
};

export const selfCheckRateLimiter = {
	async check(key: string) {
		const redis = await getRedisClient();
		if (!redis) {
			if (process.env.NODE_ENV === "production")
				throw new ApiError(503, "Layanan verifikasi belum siap");
			return;
		}
		const count = await redis.incr(`public:self-check:${key}`);
		if (count === 1)
			await redis.expire(`public:self-check:${key}`, WINDOW_SECONDS);
		if (count > SELF_CHECK_MAX_ATTEMPTS)
			throw new ApiError(
				429,
				"Terlalu banyak percobaan verifikasi. Coba lagi dalam beberapa menit.",
			);
	},
};
