import { createServer, type IncomingMessage } from "node:http";
import * as schema from "@adms/database";
import { db, pool } from "@adms/database";
import { Queue, Worker } from "bullmq";
import { and, eq } from "drizzle-orm";
import IORedis from "ioredis";
import { Server } from "socket.io";
import {
	allowedOrigins,
	redisConnection,
	requireEnv,
	workerPort,
} from "./config.js";
import { WorkerCron } from "./cron.js";
import {
	OpenWaClient,
	verifyOpenWaHmacSignature,
	verifyOpenWaWebhookSecret,
} from "./openwa.js";
import {
	type AttendanceLogJob,
	processAttendanceJob,
	type WebhookPayload,
} from "./processor.js";
import {
	assertSafeWebhookTarget,
	authorizeSocket,
	webhookHeaders,
} from "./security.js";
import { TelegramBot } from "./telegram.js";

const MAX_WEBHOOK_BYTES = 262_144;

async function readRawBody(request: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of request) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		total += buf.byteLength;
		if (total > MAX_WEBHOOK_BYTES) {
			throw new Error("Payload too large");
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks);
}

const healthQueue = new Queue("adms-logs", { connection: redisConnection() });
const healthRedis = new IORedis({
	...redisConnection(),
	maxRetriesPerRequest: 1,
});
let workerState: "starting" | "running" | "draining" = "starting";

const telegram = new TelegramBot(db);
const openwa = new OpenWaClient(db);
const workerCron = new WorkerCron(db, telegram, console, openwa);

const httpServer = createServer(async (request, response) => {
	const reqUrl = new URL(
		request.url || "/",
		`http://${request.headers.host || "localhost"}`,
	);
	if (reqUrl.pathname === "/health" || reqUrl.pathname === "/health/live") {
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ status: "ok", service: "worker" }));
		return;
	}
	if (reqUrl.pathname === "/health/ready") {
		try {
			if (workerState !== "running") throw new Error(`Worker ${workerState}`);
			await pool.query("SELECT 1");
			if ((await healthRedis.ping()) !== "PONG")
				throw new Error("Redis unavailable");
			response
				.writeHead(200, { "content-type": "application/json" })
				.end(JSON.stringify({ status: "ready", postgres: "ok", redis: "ok" }));
		} catch (error) {
			response.writeHead(503, { "content-type": "application/json" }).end(
				JSON.stringify({
					status: "not-ready",
					error:
						error instanceof Error ? error.message : "dependency unavailable",
				}),
			);
		}
		return;
	}
	if (request.method === "POST" && reqUrl.pathname === "/webhooks/openwa") {
		try {
			const rawBody = await readRawBody(request);
			const cfg = await openwa.refreshSettings(false);
			if (cfg.webhookSecret) {
				const hmacSig =
					typeof request.headers["x-openwa-signature"] === "string"
						? request.headers["x-openwa-signature"]
						: undefined;
				const provided =
					(typeof request.headers["x-openwa-secret"] === "string"
						? request.headers["x-openwa-secret"]
						: undefined) ||
					(typeof request.headers["x-api-key"] === "string"
						? request.headers["x-api-key"]
						: undefined) ||
					(typeof request.headers.api_key === "string"
						? request.headers.api_key
						: undefined) ||
					reqUrl.searchParams.get("secret") ||
					undefined;
				const validHmac = verifyOpenWaHmacSignature(
					cfg.webhookSecret,
					rawBody,
					hmacSig,
				);
				const validDirect = verifyOpenWaWebhookSecret(
					cfg.webhookSecret,
					provided,
				);
				if (!validHmac && !validDirect) {
					response
						.writeHead(401, { "content-type": "application/json" })
						.end(JSON.stringify({ error: "Unauthorized webhook" }));
					return;
				}
			}
			const payload = rawBody.byteLength
				? JSON.parse(rawBody.toString("utf8"))
				: null;
			const result = await openwa.handleWebhook(payload);
			response
				.writeHead(200, { "content-type": "application/json" })
				.end(JSON.stringify({ ok: true, ...result }));
		} catch (error) {
			const message =
				error instanceof Error ? error.message : "Invalid webhook payload";
			const status = message === "Payload too large" ? 413 : 400;
			response
				.writeHead(status, { "content-type": "application/json" })
				.end(JSON.stringify({ ok: false, error: message }));
		}
		return;
	}
	response.writeHead(404).end();
});

const io = new Server(httpServer, {
	cors: { origin: allowedOrigins(), credentials: true },
});

io.use((socket, next) => {
	try {
		const cookieToken = socket.handshake.headers.cookie
			?.split(";")
			.map((part) => part.trim().split("="))
			.find(([name]) => name === "token")?.[1];
		const token =
			(typeof socket.handshake.auth.token === "string" &&
				socket.handshake.auth.token) ||
			cookieToken;
		socket.data.user = authorizeSocket(token, requireEnv("JWT_SECRET"));
		next();
	} catch {
		next(new Error("Unauthorized"));
	}
});

io.on("connection", (socket) => {
	const user = socket.data.user as { userId: number; role: string } | undefined;
	if (!user) return;
	if (user.role === "ADMIN" || user.role === "HRD") {
		void socket.join("managers");
	}
	void socket.join(`user:${user.userId}`);
});

async function forwardWebhook(
	url: string,
	secret: string | null,
	payload: WebhookPayload,
	idempotencyKey: string,
) {
	await assertSafeWebhookTarget(url);
	const body = JSON.stringify(payload);
	const timestamp = Math.floor(Date.now() / 1000).toString();
	const response = await fetch(url, {
		method: "POST",
		headers: {
			...webhookHeaders(timestamp, secret, body),
			"idempotency-key": idempotencyKey,
		},
		body,
		redirect: "error",
		signal: AbortSignal.timeout(10_000),
	});
	if (!response.ok) throw new Error(`Webhook HTTP ${response.status}`);
}

const queueWorker = new Worker<AttendanceLogJob>(
	"adms-logs",
	async (job) => {
		console.info(
			`[worker] processing job ${job.id} emp=${job.data.log.employeeId} ts=${job.data.log.timestamp}`,
		);
		return processAttendanceJob(job.data, {
			insert: async (log) => {
				await db
					.insert(schema.attendanceLogs)
					.values(log)
					.onConflictDoNothing();
				const completed = await db
					.select({ effectName: schema.attendanceEffectCheckpoints.effectName })
					.from(schema.attendanceEffectCheckpoints)
					.where(
						and(
							eq(schema.attendanceEffectCheckpoints.employeeId, log.employeeId),
							eq(schema.attendanceEffectCheckpoints.timestamp, log.timestamp),
							eq(schema.attendanceEffectCheckpoints.type, log.type),
						),
					);
				return { completedEffects: completed.map((row) => row.effectName) };
			},
			findEmployee: async (id) => {
				const [employee] = await db
					.select({
						name: schema.employees.name,
						employeeCode: schema.employees.employeeCode,
						biometricId: schema.employees.biometricId,
						whatsappPhone: schema.employees.whatsappPhone,
						userId: schema.employees.userId,
					})
					.from(schema.employees)
					.where(eq(schema.employees.id, id));
				return employee;
			},
			findDevice: async (id) => {
				const [device] = await db
					.select({
						name: schema.devices.name,
						webhookUrl: schema.devices.webhookUrl,
						webhookSecret: schema.devices.webhookSecret,
					})
					.from(schema.devices)
					.where(eq(schema.devices.id, id));
				return device;
			},
			forward: forwardWebhook,
			notify: (data) => telegram.sendAttendanceAlert(data),
			notifyWhatsapp: (data) => openwa.sendAttendanceAlert(data),
			emit: (event, data, employeeUserId) => {
				io.to("managers").emit(event, data);
				if (employeeUserId) {
					io.to(`user:${employeeUserId}`).emit(event, data);
				}
			},
			checkpoint: async (completedEffects) => {
				const completed = completedEffects.at(-1);
				if (completed)
					await db
						.insert(schema.attendanceEffectCheckpoints)
						.values({
							employeeId: job.data.log.employeeId,
							timestamp: new Date(job.data.log.timestamp),
							type: job.data.log.type,
							effectName: completed,
						})
						.onConflictDoNothing();
				job.data.completedEffects = completedEffects;
				await job.updateData(job.data);
			},
		});
	},
	{
		connection: redisConnection(),
		concurrency: Math.max(1, Number(process.env.WORKER_CONCURRENCY) || 2),
		autorun: false,
	},
);

queueWorker.on("failed", (job, error) => {
	console.error(`Job ${job?.id ?? "unknown"} failed: ${error.message}`);
});

await telegram.start();
await openwa.refreshSettings(true);
void openwa.ensureWebhookRegistered(true).catch((error) => {
	console.warn(
		`OpenWA startup webhook auto-sync failed: ${(error as Error).message}`,
	);
});
void queueWorker.run().catch((error) => {
	console.error(`Queue worker stopped: ${(error as Error).message}`);
	workerState = "starting";
});
workerState = "running";
workerCron.start();
httpServer.listen(workerPort(), "0.0.0.0", () => {
	console.info(`Worker listening on ${workerPort()}`);
});

async function shutdown() {
	if (workerState === "draining") return;
	workerState = "draining";
	telegram.stop();
	workerCron.stop();
	await queueWorker.close();
	await healthQueue.close();
	await healthRedis.quit();
	io.close();
	httpServer.close();
	await pool.end();
}

process.once("SIGTERM", () => void shutdown());
process.once("SIGINT", () => void shutdown());
