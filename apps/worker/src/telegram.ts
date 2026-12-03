import * as schema from "@adms/database";
import { and, between, eq, gte, inArray, lte, sql } from "drizzle-orm";

type Db = typeof schema.db;
type Logger = Pick<Console, "error" | "info" | "warn">;
type InlineKeyboard = {
	inline_keyboard: { text: string; callback_data: string }[][];
};

type TelegramUpdate = {
	update_id: number;
	message?: {
		chat: { id: number };
		text?: string;
		message_id: number;
		reply_to_message?: { text: string };
	};
	callback_query?: {
		id: string;
		message: { chat: { id: number }; message_id: number };
		data: string;
	};
};

export function escapeTelegramHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function wibDateStr(now = new Date()): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Asia/Jakarta",
	}).format(now);
}

function wibDayRange(now = new Date()) {
	const dateStr = wibDateStr(now);
	const start = new Date(`${dateStr}T00:00:00+07:00`);
	return { dateStr, start, end: new Date(start.getTime() + 86_400_000 - 1) };
}

function wibMonthRange(now = new Date()) {
	const dateStr = wibDateStr(now);
	const [y = 2026, m = 1] = dateStr.split("-").map(Number);
	const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
	const mm = String(m).padStart(2, "0");
	const dd = String(daysInMonth).padStart(2, "0");
	return {
		start: new Date(`${y}-${mm}-01T00:00:00+07:00`),
		end: new Date(`${y}-${mm}-${dd}T23:59:59.999+07:00`),
	};
}

export class TelegramBot {
	private offset = 0;
	private polling = false;
	private token = "";
	private chatId = "";
	private notifyAttendance = true;
	private notifyDeviceOffline = true;
	private lastSettingsRefresh = 0;

	constructor(
		private db: Db,
		private logger: Logger = console,
	) {}

	isDeviceOfflineNotificationEnabled() {
		return this.notifyDeviceOffline;
	}

	async refreshSettings(force = true) {
		const now = Date.now();
		if (!force && now - this.lastSettingsRefresh < 30_000) return;
		this.lastSettingsRefresh = now;
		let rows: { key: string; value: string | null }[] = [];
		try {
			rows = await this.db
				.select({ key: schema.settings.key, value: schema.settings.value })
				.from(schema.settings)
				.where(
					sql`${schema.settings.key} in ('TELEGRAM_TOKEN', 'TELEGRAM_CHAT_ID', 'TELEGRAM_NOTIFY_ATTENDANCE', 'TELEGRAM_NOTIFY_DEVICE_OFFLINE')`,
				);
		} catch (error) {
			this.logger.warn(
				`Telegram settings unavailable: ${(error as Error).message}`,
			);
		}
		const settings = Object.fromEntries(
			rows.map((row) => [row.key, row.value ?? ""]),
		);
		const nextToken =
			settings.TELEGRAM_TOKEN || process.env.TELEGRAM_TOKEN || "";
		const becameConfigured = !this.token && Boolean(nextToken);
		this.token = nextToken;
		this.chatId =
			settings.TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID || "";
		this.notifyAttendance = settings.TELEGRAM_NOTIFY_ATTENDANCE !== "false";
		this.notifyDeviceOffline =
			settings.TELEGRAM_NOTIFY_DEVICE_OFFLINE !== "false";
		if (becameConfigured && !this.polling) {
			void this.start();
		}
	}

	async start() {
		await this.refreshSettings(true);
		if (!this.token) {
			this.logger.warn("Telegram bot disabled (no token configured)");
			return;
		}
		try {
			await this.apiCall("setMyCommands", {
				commands: [
					{ command: "start", description: "Menu utama" },
					{ command: "dashboard", description: "Ringkasan hari ini" },
					{ command: "bind", description: "Hubungkan NIP" },
					{ command: "absenku", description: "Cek absen pribadi" },
					{ command: "izin", description: "Ajukan izin" },
				],
			});
		} catch (error) {
			this.logger.warn(
				`Telegram setMyCommands failed: ${(error as Error).message}`,
			);
		}
		if (!this.polling) {
			this.polling = true;
			void this.poll();
		}
	}

	stop() {
		this.polling = false;
	}

	async sendNotification(message: string, chatId = this.chatId) {
		if (!this.token || !chatId) return;
		const parsedChatId = /^-?\d+$/.test(chatId.trim())
			? Number(chatId.trim())
			: chatId.trim();
		await this.apiCall("sendMessage", {
			chat_id: parsedChatId,
			text: message,
			parse_mode: "HTML",
		});
	}

	async sendAttendanceAlert(data: {
		name: string;
		time: string;
		type: string;
		status: string;
		device: string;
	}) {
		await this.refreshSettings(false);
		if (!this.notifyAttendance) return;
		const icon = data.type === "IN" ? "✅" : "🚪";
		const statusIcon = data.status === "LATE" ? " ⚠️" : "";
		await this.sendNotification(`<b>${icon} Absensi Baru</b>
━━━━━━━━━━━━━━━━━━━━━
👤 <b>${escapeTelegramHtml(data.name)}</b>
🕒 ${escapeTelegramHtml(data.time)}
🏷️ ${data.type === "IN" ? "Masuk" : "Keluar"}${statusIcon}
📍 ${escapeTelegramHtml(data.device)}`);
	}

	private isAdminChat(chatId: number): boolean {
		return Boolean(this.chatId && String(chatId) === this.chatId.trim());
	}

	private async poll() {
		while (this.polling) {
			try {
				const data = await this.apiCall<{
					ok: boolean;
					result?: TelegramUpdate[];
				}>("getUpdates", { offset: this.offset, timeout: 30 });
				for (const update of data.result ?? []) {
					this.offset = update.update_id + 1;
					if (update.message?.text) await this.handleMessage(update.message);
					if (update.callback_query)
						await this.handleCallback(update.callback_query);
				}
			} catch (error) {
				this.logger.error(
					`Telegram polling error: ${(error as Error).message}`,
				);
				await new Promise((resolve) => setTimeout(resolve, 5000));
			}
		}
	}

	private async handleMessage(message: NonNullable<TelegramUpdate["message"]>) {
		const chatId = message.chat.id;
		if (message.reply_to_message?.text.includes("NIP Anda")) {
			return this.bind(chatId, message.text?.trim());
		}
		if (message.reply_to_message?.text.includes("alasan/keterangan izin")) {
			return this.requestLeave(chatId, message.text?.trim() ?? "");
		}
		const [rawCommand = "", ...args] = (message.text ?? "").trim().split(/\s+/);
		const command = rawCommand.replace(/@\w+/g, "").toLowerCase();
		switch (command) {
			case "/start":
			case "/menu":
				return this.sendMenu(chatId);
			case "/dashboard":
				if (!this.isAdminChat(chatId)) {
					return this.sendNotification(
						"🔒 Perintah /dashboard hanya tersedia di grup/chat admin resmi.",
						String(chatId),
					);
				}
				return this.sendNotification(await this.dashboard(), String(chatId));
			case "/bind":
				return this.bind(chatId, args[0]);
			case "/absenku":
				return this.myAttendance(chatId);
			case "/izin":
				return this.requestLeave(chatId, args.join(" "));
		}
	}

	private async handleCallback(
		callback: NonNullable<TelegramUpdate["callback_query"]>,
	) {
		await this.apiCall("answerCallbackQuery", {
			callback_query_id: callback.id,
		});
		const chatId = callback.message.chat.id;
		if (callback.data === "act_dashboard") {
			if (!this.isAdminChat(chatId)) {
				return this.sendNotification(
					"🔒 Dashboard hanya dapat diakses melalui grup/chat admin resmi.",
					String(chatId),
				);
			}
			return this.sendNotification(await this.dashboard(), String(chatId));
		}
		if (callback.data === "act_bind") {
			return this.forceReply(
				chatId,
				"🔗 <b>Bind Akun</b>\nSilakan balas pesan ini dengan NIP Anda:",
			);
		}
		if (callback.data === "act_absenku") return this.myAttendance(chatId);
		if (callback.data === "act_izin") {
			return this.forceReply(
				chatId,
				"🏖️ <b>Pengajuan Izin</b>\nSilakan balas pesan ini dengan alasan/keterangan izin Anda:",
			);
		}
		return this.sendMenu(chatId);
	}

	private menuKeyboard(): InlineKeyboard {
		return {
			inline_keyboard: [
				[{ text: "📊 Dashboard", callback_data: "act_dashboard" }],
				[
					{ text: "🔗 Bind Akun", callback_data: "act_bind" },
					{ text: "📋 Cek Absenku", callback_data: "act_absenku" },
				],
				[{ text: "🏖️ Ajukan Izin", callback_data: "act_izin" }],
			],
		};
	}

	private async sendMenu(chatId: number) {
		await this.apiCall("sendMessage", {
			chat_id: chatId,
			text: "<b>🏢 ADMS Attendance Bot</b>\n━━━━━━━━━━━━━━━━━━━━━\nPilih layanan di bawah.",
			parse_mode: "HTML",
			reply_markup: this.menuKeyboard(),
		});
	}

	private async dashboard() {
		const { start, end } = wibDayRange();
		const [employees] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.employees)
			.where(eq(schema.employees.isActive, true));
		const logs = await this.db
			.select({
				employeeId: schema.attendanceLogs.employeeId,
				status: schema.attendanceLogs.status,
			})
			.from(schema.attendanceLogs)
			.where(
				and(
					eq(schema.attendanceLogs.type, "IN"),
					between(schema.attendanceLogs.timestamp, start, end),
				),
			);
		const [online] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.devices)
			.where(eq(schema.devices.isOnline, true));
		const [devices] = await this.db
			.select({ count: sql<number>`count(*)` })
			.from(schema.devices);
		const total = Number(employees?.count ?? 0);
		const present = new Set(logs.map((log) => log.employeeId)).size;
		const late = logs.filter((log) => log.status === "LATE").length;
		return `<b>📊 Dashboard Hari Ini</b>\n━━━━━━━━━━━━━━━━━━━━━\n👥 Total Pegawai: <b>${total}</b>\n✅ Hadir: <b>${present}</b>\n⚠️ Terlambat: <b>${late}</b>\n❌ Belum Absen: <b>${Math.max(0, total - present)}</b>\n📡 Perangkat: <b>${Number(online?.count ?? 0)}/${Number(devices?.count ?? 0)}</b> online`;
	}

	private async bind(chatId: number, employeeCode?: string) {
		if (!employeeCode)
			return this.forceReply(
				chatId,
				"Silakan balas pesan ini dengan NIP Anda:",
			);
		const [alreadyBound] = await this.db
			.select({ id: schema.employees.id, name: schema.employees.name })
			.from(schema.employees)
			.where(eq(schema.employees.telegramChatId, String(chatId)));
		if (alreadyBound) {
			return this.sendNotification(
				`⚠️ Akun Telegram ini sudah terhubung dengan <b>${escapeTelegramHtml(alreadyBound.name)}</b>. Hubungi admin untuk perubahan ikatan.`,
				String(chatId),
			);
		}
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(eq(schema.employees.employeeCode, employeeCode));
		if (!employee)
			return this.sendNotification(
				`❌ Pegawai dengan NIP <b>${escapeTelegramHtml(employeeCode)}</b> tidak ditemukan.`,
				String(chatId),
			);
		if (employee.telegramChatId && employee.telegramChatId !== String(chatId)) {
			return this.sendNotification(
				"🔒 NIP ini sudah terhubung ke akun Telegram lain. Hubungi admin untuk reset ikatan.",
				String(chatId),
			);
		}
		await this.db
			.update(schema.employees)
			.set({ telegramChatId: String(chatId), updatedAt: new Date() })
			.where(eq(schema.employees.id, employee.id));
		return this.sendNotification(
			`✅ Akun Telegram terhubung dengan <b>${escapeTelegramHtml(employee.name)}</b>.`,
			String(chatId),
		);
	}

	private async myAttendance(chatId: number) {
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(eq(schema.employees.telegramChatId, String(chatId)));
		if (!employee)
			return this.sendNotification(
				"⚠️ Akun belum terhubung. Gunakan /bind [NIP].",
				String(chatId),
			);
		const { start, end } = wibMonthRange();
		const logs = await this.db
			.select()
			.from(schema.attendanceLogs)
			.where(
				and(
					eq(schema.attendanceLogs.employeeId, employee.id),
					gte(schema.attendanceLogs.timestamp, start),
					lte(schema.attendanceLogs.timestamp, end),
				),
			);
		const present = new Set(logs.map((log) => wibDateStr(log.timestamp))).size;
		const late = logs.filter((log) => log.status === "LATE").length;
		return this.sendNotification(
			`👤 <b>Halo, ${escapeTelegramHtml(employee.name)}</b>\n━━━━━━━━━━━━━━━━━━━━━\n✅ Kehadiran: <b>${present} hari</b>\n⚠️ Terlambat: <b>${late} kali</b>`,
			String(chatId),
		);
	}

	private async requestLeave(chatId: number, reason: string) {
		const trimmedReason = reason.trim();
		if (!trimmedReason)
			return this.forceReply(
				chatId,
				"Silakan balas pesan ini dengan alasan/keterangan izin Anda:",
			);
		if (trimmedReason.length > 500) {
			return this.sendNotification(
				"⚠️ Alasan izin maksimal 500 karakter.",
				String(chatId),
			);
		}
		const [employee] = await this.db
			.select()
			.from(schema.employees)
			.where(eq(schema.employees.telegramChatId, String(chatId)));
		if (!employee)
			return this.sendNotification(
				"⚠️ Akun belum terhubung. Gunakan /bind [NIP].",
				String(chatId),
			);
		const today = wibDateStr();
		const [year = 2026, month = 1] = today.split("-").map(Number);
		const [lockedFund] = await this.db
			.select({ status: schema.jaspelFunds.status })
			.from(schema.jaspelFunds)
			.where(
				and(
					eq(schema.jaspelFunds.month, month),
					eq(schema.jaspelFunds.year, year),
				),
			)
			.limit(1);
		if (lockedFund && lockedFund.status !== "DRAFT") {
			return this.sendNotification(
				"⚠️ Periode Jaspel bulan ini sudah dikunci. Hubungi HRD/Admin.",
				String(chatId),
			);
		}
		const overlap = await this.db
			.select({ id: schema.leaves.id })
			.from(schema.leaves)
			.where(
				and(
					eq(schema.leaves.employeeId, employee.id),
					inArray(schema.leaves.status, ["PENDING", "APPROVED"]),
					lte(schema.leaves.startDate, today),
					gte(schema.leaves.endDate, today),
				),
			)
			.limit(1);
		if (overlap.length > 0) {
			return this.sendNotification(
				"⚠️ Anda sudah memiliki pengajuan izin/cuti aktif untuk hari ini.",
				String(chatId),
			);
		}
		await this.db.insert(schema.leaves).values({
			employeeId: employee.id,
			type: "PERMISSION",
			startDate: today,
			endDate: today,
			reason: trimmedReason,
			status: "PENDING",
		});
		await this.sendNotification(
			`📨 <b>PENGAJUAN IZIN BARU</b>\n👤 ${escapeTelegramHtml(employee.name)}\n📝 ${escapeTelegramHtml(trimmedReason)}\n📅 ${today}`,
		);
		return this.sendNotification(
			"✅ Pengajuan izin berhasil dikirim.",
			String(chatId),
		);
	}

	private async forceReply(chatId: number, text: string) {
		await this.apiCall("sendMessage", {
			chat_id: chatId,
			text,
			parse_mode: "HTML",
			reply_markup: { force_reply: true, selective: true },
		});
	}

	private async apiCall<T = unknown>(
		method: string,
		body: Record<string, unknown>,
	) {
		if (!this.token) throw new Error("Telegram token is not configured");
		const response = await fetch(
			`https://api.telegram.org/bot${this.token}/${method}`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(35_000),
			},
		);
		const result = (await response.json()) as T & {
			ok?: boolean;
			description?: string;
		};
		if (!response.ok || result.ok === false)
			throw new Error(result.description || `Telegram HTTP ${response.status}`);
		return result;
	}
}
