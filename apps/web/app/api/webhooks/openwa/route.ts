import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { settings } from "@/lib/server/container";
import {
	loadOpenWaConfig,
	verifyOpenWaHmacSignature,
	verifySecretConstantTime,
} from "@/lib/server/openwa";

export const runtime = "nodejs";

const MAX_WEBHOOK_BYTES = 262_144;

export async function POST(request: NextRequest) {
	try {
		const rawBuffer = Buffer.from(await request.arrayBuffer());
		if (rawBuffer.byteLength > MAX_WEBHOOK_BYTES) {
			return NextResponse.json(
				{ ok: false, message: "Payload too large" },
				{ status: 413 },
			);
		}
		const cfg = await loadOpenWaConfig(settings);
		if (cfg.webhookSecret) {
			const hmacSig = request.headers.get("x-openwa-signature");
			const directSecret =
				request.headers.get("x-openwa-secret") ||
				request.headers.get("x-api-key") ||
				request.headers.get("api_key") ||
				request.nextUrl.searchParams.get("secret");
			const validHmac = verifyOpenWaHmacSignature(
				cfg.webhookSecret,
				rawBuffer,
				hmacSig,
			);
			const validDirect = verifySecretConstantTime(
				cfg.webhookSecret,
				directSecret,
			);
			if (!validHmac && !validDirect) {
				return NextResponse.json(
					{ ok: false, message: "Unauthorized webhook" },
					{ status: 401 },
				);
			}
		}
		const workerPort = Number(process.env.WORKER_PORT) || 8888;
		const workerBase = (
			process.env.WORKER_INTERNAL_URL || `http://127.0.0.1:${workerPort}`
		).replace(/\/+$/, "");
		const forwardHeaders: Record<string, string> = {
			"Content-Type": "application/json",
		};
		const sigHeader = request.headers.get("x-openwa-signature");
		if (sigHeader) {
			forwardHeaders["x-openwa-signature"] = sigHeader;
		} else if (cfg.webhookSecret) {
			forwardHeaders["x-openwa-secret"] = cfg.webhookSecret;
		}
		const res = await fetch(`${workerBase}/webhooks/openwa`, {
			method: "POST",
			headers: forwardHeaders,
			body: rawBuffer,
			signal: AbortSignal.timeout(10_000),
		});
		const text = await res.text();
		return new NextResponse(text, {
			status: res.status,
			headers: { "content-type": "application/json" },
		});
	} catch (error) {
		return NextResponse.json(
			{
				ok: false,
				message: error instanceof Error ? error.message : "Webhook error",
			},
			{ status: 500 },
		);
	}
}
