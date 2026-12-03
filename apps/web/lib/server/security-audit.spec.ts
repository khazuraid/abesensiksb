import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { NextRequest } from "next/server";
import { ApiError, handle } from "./api";
import {
	formatWhatsAppChatId,
	normalizeWhatsappNumber,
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

test("OpenWA web helpers normalize Indonesian phone numbers and verify secrets", () => {
	assert.equal(normalizeWhatsappNumber("0856-7890-1234"), "6285678901234");
	assert.equal(formatWhatsAppChatId("085678901234"), "6285678901234@c.us");
	assert.equal(formatWhatsAppChatId("120363000000@g.us"), "120363000000@g.us");
	assert.equal(verifySecretConstantTime("secret-1", "secret-1"), true);
	assert.equal(verifySecretConstantTime("secret-1", "secret-2"), false);
});
