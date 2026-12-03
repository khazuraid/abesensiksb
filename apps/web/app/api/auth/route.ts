import { LoginSchema } from "@adms/shared-types";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { ApiError, handle, parseWith } from "@/lib/server/api";
import {
	createToken,
	readSession,
	sessionCookieOptions,
} from "@/lib/server/auth";
import { audit, auth, users } from "@/lib/server/container";
import {
	extractClientIp,
	loginRateLimiter,
} from "@/lib/server/login-rate-limit";

const profileSchema = z
	.object({
		name: z.string().min(1).max(255).optional(),
		email: z.string().email().optional(),
	})
	.refine((value) => value.name || value.email, "No changes supplied");
const passwordSchema = z.object({
	currentPassword: z.string().min(1),
	newPassword: z.string().min(12),
});

export async function POST(request: NextRequest) {
	return handle(request, async ({ body }) => {
		const data = parseWith(LoginSchema, body);
		const ip = extractClientIp(request);
		const key = `${ip}:${data.email.toLowerCase()}`;
		await loginRateLimiter.check(key, data.email);
		let result: Awaited<ReturnType<typeof auth.login>>;
		try {
			result = await auth.login(data);
		} catch (error) {
			await audit
				.record({
					action: "LOGIN_FAILED",
					target: "auth",
					details: { email: data.email.toLowerCase(), ip },
				})
				.catch(() => undefined);
			throw error;
		}
		await loginRateLimiter.reset(key, data.email);
		await audit
			.record({
				userId: result.user.id,
				action: "LOGIN",
				target: "auth",
				details: { ip },
			})
			.catch(() => undefined);
		const response = NextResponse.json(result);
		response.cookies.set(
			"token",
			result.access_token,
			sessionCookieOptions(request),
		);
		return response;
	});
}

export async function GET(request: NextRequest) {
	return handle(request, async () => {
		const session = await readSession(request);
		const user = await users.findOne(session.userId);
		if (!user || user.sessionVersion !== (session.sessionVersion ?? 0))
			throw new ApiError(401, "Sesi tidak berlaku lagi");
		return Object.fromEntries(
			Object.entries(user).filter(([key]) => key !== "password"),
		);
	});
}

export async function PATCH(request: NextRequest) {
	return handle(request, async ({ body }) => {
		const session = await readSession(request);
		const user = await users.findOne(session.userId);
		if (!user || user.sessionVersion !== (session.sessionVersion ?? 0))
			throw new ApiError(401, "Sesi tidak berlaku lagi");
		const action = request.nextUrl.searchParams.get("action") ?? "profile";
		if (action === "password") {
			const data = parseWith(passwordSchema, body);
			const result = await auth.changePassword(
				session.userId,
				data.currentPassword,
				data.newPassword,
			);
			const refreshed = await users.findOne(session.userId);
			const response = NextResponse.json(result);
			if (refreshed) {
				response.cookies.set(
					"token",
					createToken({
						userId: refreshed.id,
						email: refreshed.email,
						role: refreshed.role,
						sessionVersion: refreshed.sessionVersion,
					}),
					sessionCookieOptions(request),
				);
			}
			return response;
		}
		return users.update(session.userId, parseWith(profileSchema, body));
	});
}

export async function DELETE(request: NextRequest) {
	return handle(request, async () => {
		const response = NextResponse.json({ message: "Logged out" });
		response.cookies.set("token", "", {
			...sessionCookieOptions(request),
			httpOnly: true,
			path: "/",
			maxAge: 0,
		});
		return response;
	});
}
