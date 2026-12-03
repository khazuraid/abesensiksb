import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { ApiError, handle } from "./api";
import {
	extractSessionsList,
	extractWebhooksList,
	formatWhatsAppChatId,
	normalizeOpenWaEndpoint,
	normalizeWhatsappNumber,
	resolveOpenWaWebhookUrl,
	verifyOpenWaHmacSignature,
	verifySecretConstantTime,
} from "./openwa";
import { AdmsService } from "./services";

test("handle enforces actual body byte limit even without content-length header", async () => {
	const oversizedPayload = JSON.stringify({ data: "a".repeat(1_050_000) });
	const req = new NextRequest("http://localhost/api/test", {
		method: "POST",
		body: oversizedPayload,
		headers: { "content-type": "application/json" },
	});
	const response = await handle(req, async ({ body }) => body);
	assert.equal(response.status, 413);
});

test("handle rejects cross-origin Referer when Origin header is omitted", async () => {
	const req = new NextRequest("http://localhost/api/test", {
		method: "POST",
		body: JSON.stringify({ ok: true }),
		headers: {
			"content-type": "application/json",
			referer: "https://evil.example/form",
		},
	});
	const response = await handle(req, async ({ body }) => body);
	assert.equal(response.status, 403);
});

test("handlePhotoUpload rejects non-image payloads and dot-traversal segments", async () => {
	const adms = new AdmsService({} as never, {} as never, {} as never, console);
	await assert.rejects(
		() =>
			adms.handlePhotoUpload(
				"..",
				"..",
				"evil.html",
				Buffer.from("<html>xss</html>"),
			),
		(error) => error instanceof ApiError && error.status === 400,
	);
});

test("uploads route enforces sessionVersion and normalized path checks", () => {
	const uploadsRoute = readFileSync(
		resolve(process.cwd(), "app/uploads/[...path]/route.ts"),
		"utf8",
	);
	assert.match(uploadsRoute, /sessionVersion/);
	assert.match(uploadsRoute, /normalizedSegments/);
	assert.match(uploadsRoute, /segment === "\.\."/);
});

test("GET /api/users/:id uses findPublicOne without exposing password hash", () => {
	const apiRoute = readFileSync(
		resolve(process.cwd(), "app/api/[[...path]]/route.ts"),
		"utf8",
	);
	assert.match(apiRoute, /users\.findPublicOne/);
});

test("OpenWA web helpers normalize Indonesian phone numbers, gateway URLs, sessions, and HMAC signatures", () => {
	assert.equal(normalizeWhatsappNumber("0856-7890-1234"), "6285678901234");
	assert.equal(
		normalizeWhatsappNumber("6285678901234:12@s.whatsapp.net"),
		"6285678901234",
	);
	assert.equal(formatWhatsAppChatId("085678901234"), "6285678901234@c.us");
	assert.equal(formatWhatsAppChatId("120363000000@g.us"), "120363000000@g.us");
	assert.equal(formatWhatsAppChatId("998877@lid"), "998877@lid");
	assert.equal(verifySecretConstantTime("secret-1", "secret-1"), true);
	assert.equal(verifySecretConstantTime("secret-1", "secret-2"), false);
	assert.deepEqual(
		normalizeOpenWaEndpoint(
			"https://wa.example.com/api/sessions/abc-123/messages/send-text",
		),
		{ baseUrl: "https://wa.example.com", sessionId: "abc-123" },
	);
	assert.deepEqual(normalizeOpenWaEndpoint("http://localhost:2785/api/"), {
		baseUrl: "http://localhost:2785",
		sessionId: "",
	});
	const sessions = extractSessionsList({
		data: [
			{ id: "sess-1", name: "Main", status: "ready", phoneNumber: "62812" },
		],
	});
	assert.equal(sessions.length, 1);
	assert.equal(sessions[0]?.id, "sess-1");
	const raw = JSON.stringify({ event: "message.received" });
	const sig = `sha256=${createHmac("sha256", "whsec").update(raw).digest("hex")}`;
	assert.equal(verifyOpenWaHmacSignature("whsec", raw, sig), true);
	assert.equal(verifyOpenWaHmacSignature("whsec", raw, "sha256=bad"), false);
	assert.equal(
		resolveOpenWaWebhookUrl("", "https://absensi.example.com"),
		"https://absensi.example.com/api/webhooks/openwa",
	);
	assert.equal(
		resolveOpenWaWebhookUrl("https://absensi.example.com/"),
		"https://absensi.example.com/api/webhooks/openwa",
	);
	assert.equal(
		resolveOpenWaWebhookUrl("http://absensi:8888/webhooks/openwa"),
		"http://absensi:8888/webhooks/openwa",
	);
	const hooks = extractWebhooksList({
		data: [
			{
				id: "wh-1",
				url: "https://absensi.example.com/api/webhooks/openwa",
				events: ["message.received"],
				isActive: true,
			},
		],
	});
	assert.equal(hooks.length, 1);
	assert.equal(hooks[0]?.id, "wh-1");
});
