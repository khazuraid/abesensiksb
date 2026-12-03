import { jwtVerify } from "jose";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

async function hasValidJwt(token: string | undefined): Promise<boolean> {
	if (!token) return false;
	const secret = process.env.JWT_SECRET;
	if (!secret) return false;
	try {
		await jwtVerify(token, new TextEncoder().encode(secret));
		return true;
	} catch {
		return false;
	}
}

export async function middleware(request: NextRequest) {
	const token = request.cookies.get("token")?.value;
	const { pathname } = request.nextUrl;
	const requestHeaders = new Headers(request.headers);
	if (!requestHeaders.has("x-forwarded-host")) {
		requestHeaders.set(
			"x-forwarded-host",
			request.headers.get("host") ?? request.nextUrl.host,
		);
	}
	if (!requestHeaders.has("x-forwarded-proto")) {
		requestHeaders.set(
			"x-forwarded-proto",
			request.nextUrl.protocol.replace(":", ""),
		);
	}
	const next = () =>
		NextResponse.next({ request: { headers: requestHeaders } });

	if (pathname === "/login") {
		if (token && (await hasValidJwt(token))) {
			return NextResponse.redirect(new URL("/dashboard", request.url));
		}
		const response = next();
		if (token) {
			response.cookies.set("token", "", {
				httpOnly: true,
				path: "/",
				maxAge: 0,
			});
		}
		return response;
	}
	if (
		pathname === "/" ||
		pathname.startsWith("/api/public/") ||
		pathname.startsWith("/api/webhooks/") ||
		pathname === "/api/health-db" ||
		pathname === "/api/auth" ||
		pathname === "/api/auth/login" ||
		(process.env.NODE_ENV !== "production" &&
			(pathname === "/prototype" || pathname.startsWith("/prototype/")))
	)
		return next();

	if (!token) return NextResponse.redirect(new URL("/login", request.url));
	return next();
}

export const proxy = middleware;

export const config = {
	matcher: ["/((?!iclock|uploads|_next/static|_next/image|favicon.ico).*)"],
};
