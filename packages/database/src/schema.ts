import { relations, sql } from "drizzle-orm";
import {
	boolean,
	check,
	date,
	doublePrecision,
	index,
	integer,
	jsonb,
	pgEnum,
	pgTable,
	serial,
	text,
	time,
	timestamp,
	uniqueIndex,
	varchar,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["ADMIN", "HRD", "USER"]);

export const attendanceTypeEnum = pgEnum("attendance_type", ["IN", "OUT"]);

export const attendanceStatusEnum = pgEnum("attendance_status", [
	"PRESENT",
	"LATE",
	"ABSENT",
	"EARLY_OUT",
]);

export const correctionStatusEnum = pgEnum("correction_status", [
	"PENDING",
	"PROCESSING",
	"APPROVED",
	"REJECTED",
]);
export const jaspelStatusEnum = pgEnum("jaspel_status", [
	"DRAFT",
	"REVIEWED",
	"FINAL",
	"LOCKED",
]);

export const users = pgTable("users", {
	id: serial("id").primaryKey(),

	email: varchar("email", { length: 255 }).notNull().unique(),

	// Password wajib disimpan dalam bentuk hash, bukan teks asli
	password: varchar("password", { length: 255 }).notNull(),

	name: varchar("name", { length: 255 }).notNull(),

	role: roleEnum("role").notNull().default("USER"),
	sessionVersion: integer("session_version").notNull().default(0),

	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const employees = pgTable("employees", {
	id: serial("id").primaryKey(),

	// Opsional: pegawai bisa punya akun login
	userId: integer("user_id").references(() => users.id, {
		onDelete: "set null",
	}),

	// Bisa diisi NIP, NIK, atau kode pegawai internal
	employeeCode: varchar("employee_code", { length: 100 }).notNull().unique(),

	name: varchar("name", { length: 255 }).notNull(),

	department: varchar("department", { length: 100 }),
	position: varchar("position", { length: 100 }),
	branch: varchar("branch", { length: 100 }),

	// Untuk perhitungan Jaspel
	golongan: varchar("golongan", { length: 20 }),
	pendidikan: varchar("pendidikan", { length: 20 }),
	joinDate: date("join_date"),

	// Array of shift IDs that apply to this employee
	shiftIds: jsonb("shift_ids").$type<number[]>().default([]).notNull(),

	// USERID pada mesin biometrik (PIN). Null = belum tersinkron
	biometricId: varchar("biometric_id", { length: 50 }).unique(),
	biometricSyncedAt: timestamp("biometric_synced_at"),

	// Telegram Chat ID for bot interactions (Self-Service)
	telegramChatId: varchar("telegram_chat_id", { length: 50 }).unique(),

	// WhatsApp phone number (normalized e.g. 6281234567890) for OpenWA notifications & 2-way bot
	whatsappPhone: varchar("whatsapp_phone", { length: 30 }).unique(),

	isActive: boolean("is_active").default(true).notNull(),

	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const shifts = pgTable("shifts", {
	id: serial("id").primaryKey(),

	name: varchar("name", { length: 100 }).notNull(),

	// Format HH:mm, contoh 07:30
	startTime: time("start_time").notNull(),
	endTime: time("end_time").notNull(),

	// Toleransi keterlambatan (menit) setelah startTime
	toleranceMinutes: integer("tolerance_minutes").default(0).notNull(),

	// Toleransi pulang awal (menit) sebelum endTime — jika pulang sebelum ini = EARLY_OUT
	earlyOutTolerance: integer("early_out_tolerance").default(0).notNull(),

	// Batas maksimal jam masuk — lewat dari ini dianggap ABSENT (format HH:mm)
	maxLateTime: time("max_late_time"),

	// Batas awal jam masuk (paling cepat boleh absen)
	minInTime: time("min_in_time"),

	// Batas minimal jam pulang — pulang sebelum ini dianggap ABSENT (format HH:mm)
	minOutTime: time("min_out_time"),

	// Batas maksimal jam pulang — lebih dari ini tidak dihitung (atau lembur)
	maxOutTime: time("max_out_time"),

	// Hari kerja aktif untuk shift ini (array: 0=Minggu, 1=Senin, ..., 6=Sabtu)
	// Contoh: [1,2,3,4,5] = Senin-Jumat
	workDays: jsonb("work_days")
		.$type<number[]>()
		.default([1, 2, 3, 4, 5])
		.notNull(),

	// Tanggal berlaku shift (opsional, jika null = berlaku selamanya)
	effectiveFrom: date("effective_from"),
	effectiveTo: date("effective_to"),

	isActive: boolean("is_active").default(true).notNull(),

	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const employeeShiftAssignments = pgTable(
	"employee_shift_assignments",
	{
		id: serial("id").primaryKey(),
		employeeId: integer("employee_id")
			.notNull()
			.references(() => employees.id, { onDelete: "cascade" }),
		shiftId: integer("shift_id")
			.notNull()
			.references(() => shifts.id, { onDelete: "restrict" }),
		assignmentGroupId: varchar("assignment_group_id", { length: 36 }).notNull(),
		startDate: date("start_date").notNull(),
		endDate: date("end_date"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		index("idx_employee_shift_assignments_employee_period").on(
			table.employeeId,
			table.startDate,
			table.endDate,
		),
		index("idx_employee_shift_assignments_shift").on(table.shiftId),
		check(
			"chk_employee_shift_assignment_range",
			sql`${table.endDate} IS NULL OR ${table.endDate} >= ${table.startDate}`,
		),
	],
);

export const admsDeviceClaimStatusEnum = pgEnum("adms_device_claim_status", [
	"PENDING",
	"APPROVED",
	"REJECTED",
]);

export const devices = pgTable("devices", {
	id: serial("id").primaryKey(),

	serialNumber: varchar("serial_number", { length: 100 }).notNull().unique(),

	name: varchar("name", { length: 255 }).notNull(),

	location: varchar("location", { length: 255 }),

	latitude: varchar("latitude", { length: 50 }),
	longitude: varchar("longitude", { length: 50 }),

	ipAddress: varchar("ip_address", { length: 50 }),

	// Webhook URL untuk forward attendance data (comma-separated untuk multiple)
	webhookUrl: text("webhook_url"),

	// Webhook secret untuk signature verification
	webhookSecret: varchar("webhook_secret", { length: 255 }),

	// Delay polling interval (detik)
	delay: integer("delay").default(30).notNull(),

	// Error delay (detik) - interval saat error
	errorDelay: integer("error_delay").default(60).notNull(),

	isOnline: boolean("is_online").default(false).notNull(),

	isBlocked: boolean("is_blocked").default(false).notNull(),

	stamp: varchar("stamp", { length: 50 }).default("0"),
	opStamp: varchar("op_stamp", { length: 50 }).default("0"),

	firmwareVersion: varchar("firmware_version", { length: 100 }),
	model: varchar("model", { length: 100 }),
	macAddress: varchar("mac_address", { length: 50 }),
	totalUsers: integer("total_users"),
	totalFingerprints: integer("total_fingerprints"),
	totalAttendances: integer("total_attendances"),
	deviceTimezone: varchar("device_timezone", { length: 10 }).default("7"),
	rawData: text("raw_data"),

	lastSeen: timestamp("last_seen"),

	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const admsDeviceClaims = pgTable(
	"adms_device_claims",
	{
		id: serial("id").primaryKey(),
		sourceIp: varchar("source_ip", { length: 50 }).notNull(),
		endpoint: varchar("endpoint", { length: 100 }).notNull(),
		userAgent: varchar("user_agent", { length: 255 }),
		deviceId: integer("device_id").references(() => devices.id, {
			onDelete: "set null",
		}),
		status: admsDeviceClaimStatusEnum("status").default("PENDING").notNull(),
		firstSeen: timestamp("first_seen").defaultNow().notNull(),
		lastSeen: timestamp("last_seen").defaultNow().notNull(),
		resolvedBy: integer("resolved_by").references(() => users.id, {
			onDelete: "set null",
		}),
		resolvedAt: timestamp("resolved_at"),
	},
	(table) => [
		index("idx_adms_device_claims_pending_seen").on(
			table.status,
			table.lastSeen,
		),
	],
);

export const attendanceLogs = pgTable(
	"attendance_logs",
	{
		id: serial("id").primaryKey(),

		employeeId: integer("employee_id")
			.notNull()
			.references(() => employees.id, {
				onDelete: "restrict",
			}),

		deviceId: integer("device_id").references(() => devices.id, {
			onDelete: "set null",
		}),

		timestamp: timestamp("timestamp").notNull(),

		type: attendanceTypeEnum("type").notNull(),

		status: attendanceStatusEnum("status").notNull().default("PRESENT"),

		photoUrl: text("photo_url"),

		verified: boolean("verified").default(true).notNull(),

		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_attendance_employee_timestamp_type").on(
			table.employeeId,
			table.timestamp,
			table.type,
		),
		index("idx_attendance_employee_timestamp").on(
			table.employeeId,
			table.timestamp,
		),
		index("idx_attendance_timestamp").on(table.timestamp),
	],
);

export const attendanceCorrections = pgTable("attendance_corrections", {
	id: serial("id").primaryKey(),
	attendanceLogId: integer("attendance_log_id")
		.notNull()
		.references(() => attendanceLogs.id, { onDelete: "cascade" }),
	requestedBy: integer("requested_by")
		.notNull()
		.references(() => users.id, { onDelete: "restrict" }),
	reviewedBy: integer("reviewed_by").references(() => users.id, {
		onDelete: "set null",
	}),
	oldTimestamp: timestamp("old_timestamp").notNull(),
	newTimestamp: timestamp("new_timestamp").notNull(),
	reason: text("reason").notNull(),
	status: correctionStatusEnum("status").default("PENDING").notNull(),
	reviewNote: text("review_note"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const commandStatusEnum = pgEnum("command_status", [
	"PENDING",
	"SENT",
	"COMPLETED",
	"ERROR",
]);

export const deviceCommands = pgTable("device_commands", {
	id: serial("id").primaryKey(),
	deviceId: integer("device_id")
		.notNull()
		.references(() => devices.id, {
			onDelete: "cascade",
		}),
	command: text("command").notNull(),
	status: commandStatusEnum("status").default("PENDING").notNull(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const auditLogs = pgTable("audit_logs", {
	id: serial("id").primaryKey(),
	userId: integer("user_id").references(() => users.id, {
		onDelete: "set null",
	}),
	action: varchar("action", { length: 50 }).notNull(), // CREATE, UPDATE, DELETE, LOGIN
	target: varchar("target", { length: 100 }).notNull(), // table name or feature
	details: jsonb("details"), // metadata: { old: ..., new: ..., ip: ... }
	createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const leaveStatusEnum = pgEnum("leave_status", [
	"PENDING",
	"APPROVED",
	"REJECTED",
]);

export const leaveTypeEnum = pgEnum("leave_type", [
	"ANNUAL",
	"SICK",
	"PERMISSION",
	"MATERNITY",
	"OTHER",
]);

export const leaves = pgTable(
	"leaves",
	{
		id: serial("id").primaryKey(),
		employeeId: integer("employee_id")
			.notNull()
			.references(() => employees.id, { onDelete: "cascade" }),
		type: leaveTypeEnum("type").notNull(),
		startDate: date("start_date").notNull(),
		endDate: date("end_date").notNull(),
		reason: text("reason"),
		rejectionReason: text("rejection_reason"),
		status: leaveStatusEnum("status").default("PENDING").notNull(),
		approvedBy: integer("approved_by").references(() => users.id, {
			onDelete: "set null",
		}),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(table) => [
		check("chk_leaves_date_range", sql`${table.startDate} <= ${table.endDate}`),
	],
);

/**
 * Hari libur / cuti perusahaan untuk Work Calendar
 */
export const holidays = pgTable("holidays", {
	id: serial("id").primaryKey(),
	date: date("date").notNull().unique(),
	name: varchar("name", { length: 255 }).notNull(),
	description: text("description"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Konfigurasi sistem (Telegram token, MinIO bucket, dll)
 */
export const settings = pgTable("settings", {
	id: serial("id").primaryKey(),
	key: varchar("key", { length: 100 }).notNull().unique(),
	value: text("value"),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Template sidik jari dari mesin (untuk clone antar device)
 */
export const fingerprintTemplates = pgTable("fingerprint_templates", {
	id: serial("id").primaryKey(),
	deviceId: integer("device_id")
		.notNull()
		.references(() => devices.id, { onDelete: "cascade" }),
	userId: varchar("user_id", { length: 50 }).notNull(),
	fid: varchar("fid", { length: 10 }).notNull(),
	size: integer("size"),
	valid: boolean("valid").default(true),
	template: text("template"),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * RELATIONS
 */

export const usersRelations = relations(users, ({ one, many }) => ({
	employee: one(employees, {
		fields: [users.id],
		references: [employees.userId],
	}),
	auditLogs: many(auditLogs),
}));

export const auditLogsRelations = relations(auditLogs, ({ one }) => ({
	user: one(users, {
		fields: [auditLogs.userId],
		references: [users.id],
	}),
}));

export const employeesRelations = relations(employees, ({ one, many }) => ({
	user: one(users, {
		fields: [employees.userId],
		references: [users.id],
	}),
	attendanceLogs: many(attendanceLogs),
	jaspelVariables: one(employeeJaspelVariables),
	jaspelDistributions: many(jaspelDistributions),
	shiftAssignments: many(employeeShiftAssignments),
}));

export const shiftsRelations = relations(shifts, ({ many }) => ({
	assignments: many(employeeShiftAssignments),
}));

export const employeeShiftAssignmentsRelations = relations(
	employeeShiftAssignments,
	({ one }) => ({
		employee: one(employees, {
			fields: [employeeShiftAssignments.employeeId],
			references: [employees.id],
		}),
		shift: one(shifts, {
			fields: [employeeShiftAssignments.shiftId],
			references: [shifts.id],
		}),
	}),
);

export const devicesRelations = relations(devices, ({ many }) => ({
	attendanceLogs: many(attendanceLogs),
	commands: many(deviceCommands),
	claims: many(admsDeviceClaims),
}));

export const admsDeviceClaimsRelations = relations(
	admsDeviceClaims,
	({ one }) => ({
		device: one(devices, {
			fields: [admsDeviceClaims.deviceId],
			references: [devices.id],
		}),
		resolvedByUser: one(users, {
			fields: [admsDeviceClaims.resolvedBy],
			references: [users.id],
		}),
	}),
);

export const deviceCommandsRelations = relations(deviceCommands, ({ one }) => ({
	device: one(devices, {
		fields: [deviceCommands.deviceId],
		references: [devices.id],
	}),
}));

export const attendanceLogsRelations = relations(attendanceLogs, ({ one }) => ({
	employee: one(employees, {
		fields: [attendanceLogs.employeeId],
		references: [employees.id],
	}),

	device: one(devices, {
		fields: [attendanceLogs.deviceId],
		references: [devices.id],
	}),
}));

/**
 * JASA PELAYANAN (JASPEL) / REMUNERATION TABLES
 */

export const jaspelFunds = pgTable(
	"jaspel_funds",
	{
		id: serial("id").primaryKey(),
		month: integer("month").notNull(),
		year: integer("year").notNull(),
		totalFund: integer("total_fund").notNull(), // Jumlah Jasa Pelayanan (dibagikan)
		pendapatan: integer("pendapatan").default(0).notNull(), // Pendapatan Kapitasi
		operasional: integer("operasional").default(0).notNull(), // Biaya Operasional
		namaPuskesmas: varchar("nama_puskesmas", { length: 255 })
			.default("")
			.notNull(),
		status: jaspelStatusEnum("status").default("DRAFT").notNull(),
		formulaVersion: varchar("formula_version", { length: 50 })
			.default("RBFI-2026.1")
			.notNull(),
		ruleSnapshot: jsonb("rule_snapshot")
			.$type<Record<string, unknown>>()
			.default({})
			.notNull(),
		reviewedBy: integer("reviewed_by").references(() => users.id, {
			onDelete: "set null",
		}),
		finalizedBy: integer("finalized_by").references(() => users.id, {
			onDelete: "set null",
		}),
		lockedAt: timestamp("locked_at"),
		createdAt: timestamp("created_at").defaultNow().notNull(),
		updatedAt: timestamp("updated_at").defaultNow().notNull(),
	},
	(t) => [uniqueIndex("uq_jaspel_funds_month_year").on(t.month, t.year)],
);

export const employeeJaspelVariables = pgTable("employee_jaspel_variables", {
	id: serial("id").primaryKey(),
	employeeId: integer("employee_id")
		.notNull()
		.unique()
		.references(() => employees.id, { onDelete: "cascade" }),
	// Col 1: Poin Jenis Ketenagaan (150/100/80/60/dll)
	jenisKetenagaanPoin: doublePrecision("jenis_ketenagaan_poin")
		.default(0)
		.notNull(),
	// Col 2: Masa Kerja (tahun)
	masaKerja: integer("masa_kerja").default(0).notNull(),
	// Col 3: Poin Masa Kerja (2/5/10/15/25)
	masaKerjaPoin: doublePrecision("masa_kerja_poin").default(0).notNull(),
	// Col 6: Rangkap Tugas Administrasi
	rangkapTugas: doublePrecision("rangkap_tugas").default(0).notNull(),
	// Col 7: Tanggung Jawab Klaster
	tanggungJawabKlaster: doublePrecision("tanggung_jawab_klaster")
		.default(0)
		.notNull(),
	createdAt: timestamp("created_at").defaultNow().notNull(),
	updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const jaspelDistributions = pgTable(
	"jaspel_distributions",
	{
		id: serial("id").primaryKey(),
		month: integer("month").notNull(),
		year: integer("year").notNull(),
		employeeId: integer("employee_id")
			.notNull()
			.references(() => employees.id, { onDelete: "cascade" }),

		// Data histori (supaya tidak berubah jika variabel diedit)
		jenisKetenagaanPoin: doublePrecision("jenis_ketenagaan_poin").notNull(),
		masaKerja: integer("masa_kerja").notNull(),
		masaKerjaPoin: doublePrecision("masa_kerja_poin").notNull(),
		rangkapTugas: doublePrecision("rangkap_tugas").notNull(),
		tanggungJawabKlaster: doublePrecision("tanggung_jawab_klaster").notNull(),

		// Kehadiran (dari absensi)
		hariMasukKerja: integer("hari_masuk_kerja").notNull(), // Col 4
		hariKerja: integer("hari_kerja").notNull(), // Col 5

		// Hasil perhitungan
		poinVariabelKetenagaan: doublePrecision(
			"poin_variabel_ketenagaan",
		).notNull(), // Col 8 = 1+3+6+7
		persentaseKehadiran: doublePrecision("persentase_kehadiran").notNull(), // Col 9 = 4/5
		jumlahTotalPoin: doublePrecision("jumlah_total_poin").notNull(), // Col 10 = 8 × 4/5
		pagu: integer("pagu").notNull(), // Col 11 (dana total)
		finalAmount: integer("final_amount").notNull(), // Col 12 = uang jaspel

		createdAt: timestamp("created_at").defaultNow().notNull(),
	},
	(t) => [
		uniqueIndex("uq_jaspel_dist_period_employee").on(
			t.month,
			t.year,
			t.employeeId,
		),
		index("idx_jaspel_dist_employee").on(t.employeeId),
	],
);

export const workerCronRuns = pgTable(
	"worker_cron_runs",
	{
		jobName: varchar("job_name", { length: 100 }).notNull(),
		periodKey: varchar("period_key", { length: 100 }).notNull(),
		status: varchar("status", { length: 20 }).notNull().default("RUNNING"),
		startedAt: timestamp("started_at").defaultNow().notNull(),
		completedAt: timestamp("completed_at"),
	},
	(table) => [
		uniqueIndex("uq_worker_cron_runs_job_period").on(
			table.jobName,
			table.periodKey,
		),
	],
);

export const attendanceEffectCheckpoints = pgTable(
	"attendance_effect_checkpoints",
	{
		employeeId: integer("employee_id").notNull(),
		timestamp: timestamp("timestamp").notNull(),
		type: attendanceTypeEnum("type").notNull(),
		effectName: varchar("effect_name", { length: 255 }).notNull(),
		completedAt: timestamp("completed_at").defaultNow().notNull(),
	},
	(table) => [
		uniqueIndex("uq_attendance_effect_checkpoint").on(
			table.employeeId,
			table.timestamp,
			table.type,
			table.effectName,
		),
	],
);

export const employeeJaspelVariablesRelations = relations(
	employeeJaspelVariables,
	({ one }) => ({
		employee: one(employees, {
			fields: [employeeJaspelVariables.employeeId],
			references: [employees.id],
		}),
	}),
);

export const jaspelDistributionsRelations = relations(
	jaspelDistributions,
	({ one }) => ({
		employee: one(employees, {
			fields: [jaspelDistributions.employeeId],
			references: [employees.id],
		}),
	}),
);
