"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Bell,
	Bot,
	Building2,
	Calendar,
	CheckCircle2,
	Loader2,
	MessageCircle,
	RefreshCw,
	Save,
	Send,
	ShieldCheck,
	XCircle,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/ui/page-header";
import api from "@/lib/api";
import { cn } from "@/lib/utils";

interface Setting {
	id: number;
	key: string;
	value: string | null;
}

interface OpenWaSessionInfo {
	id: string;
	name: string | null;
	status: string;
	phoneNumber: string | null;
}

interface OpenWaStatus {
	configured: boolean;
	enabled: boolean;
	connected: boolean;
	hostNumber: string | null;
	sessionId?: string | null;
	sessions?: OpenWaSessionInfo[];
	webhook?: {
		registered: boolean;
		url: string | null;
		count: number;
	};
	message: string;
}

const toSettingValues = (settings: Setting[] = []) =>
	Object.fromEntries(
		settings.map((setting) => [setting.key, setting.value ?? ""]),
	);

const defaults = {
	INSTITUTION_NAME: "Puskesmas & Layanan Kesehatan",
	TELEGRAM_TOKEN: "",
	TELEGRAM_CHAT_ID: "",
	TELEGRAM_NOTIFY_ATTENDANCE: "true",
	TELEGRAM_NOTIFY_DEVICE_OFFLINE: "true",
	OPENWA_ENABLED: "false",
	OPENWA_API_URL: "",
	OPENWA_SESSION_ID: "",
	OPENWA_API_KEY: "",
	OPENWA_WEBHOOK_SECRET: "",
	OPENWA_WEBHOOK_URL: "",
	OPENWA_GROUP_ID: "",
	OPENWA_NOTIFY_ATTENDANCE_GROUP: "true",
	OPENWA_NOTIFY_ATTENDANCE_EMPLOYEE: "true",
	OPENWA_NOTIFY_DEVICE_OFFLINE: "true",
	OPENWA_NOTIFY_DAILY_REPORT: "true",
	OPENWA_NOTIFY_LEAVE: "true",
	OPENWA_NOTIFY_MISSING_CLOCKIN: "true",
	OPENWA_REMINDER_TIME: "08:00",
	OPENWA_NOTIFY_MISSING_CLOCKOUT: "true",
	OPENWA_CLOCKOUT_REMINDER_TIME: "16:30",
	OPENWA_ANTIBAN_ENABLED: "true",
	OPENWA_ANTIBAN_MIN_DELAY_SEC: "4",
	OPENWA_ANTIBAN_MAX_DELAY_SEC: "12",
	OPENWA_ANTIBAN_MAX_PER_HOUR: "40",
	OPENWA_ANTIBAN_MAX_PER_DAY: "200",
	OPENWA_ANTIBAN_BATCH_SIZE: "10",
	OPENWA_ANTIBAN_BATCH_PAUSE_SEC: "60",
	OPENWA_ANTIBAN_RECIPIENT_COOLDOWN_SEC: "30",
	OPENWA_ANTIBAN_QUIET_START: "21:30",
	OPENWA_ANTIBAN_QUIET_END: "05:30",
	OPENWA_ANTIBAN_CHECK_NUMBER: "true",
	OPENWA_ANTIBAN_TYPING: "true",
	OPENWA_ANTIBAN_VARIATION: "true",
	HOLIDAY_API_URL: "",
	HOLIDAY_API_KEY: "",
};

export default function SettingsPage() {
	const queryClient = useQueryClient();
	const [activeTab, setActiveTab] = React.useState<
		"institution" | "whatsapp" | "telegram" | "holiday" | "notify"
	>("institution");
	const [changes, setChanges] = React.useState<Partial<typeof defaults>>({});
	const [testPhone, setTestPhone] = React.useState("");

	const { data: settings } = useQuery<Setting[]>({
		queryKey: ["settings"],
		queryFn: async () => (await api.get("/settings")).data,
	});

	const {
		data: openWaStatus,
		isFetching: checkingWa,
		refetch: refetchWaStatus,
	} = useQuery<OpenWaStatus>({
		queryKey: ["openwa-status"],
		queryFn: async () => (await api.get("/openwa/status")).data,
		enabled: activeTab === "whatsapp",
		retry: false,
	});

	const form = React.useMemo(() => {
		const stored = toSettingValues(settings);
		return { ...defaults, ...stored, ...changes };
	}, [settings, changes]);

	const saveMutation = useMutation({
		mutationFn: async (data: typeof defaults) => {
			return (await api.put("/settings", data)).data as {
				message?: string;
				webhookSync?: {
					synced: boolean;
					message: string;
					secretGenerated?: boolean;
				};
			};
		},
		onSuccess: (res) => {
			queryClient.invalidateQueries({ queryKey: ["settings"] });
			queryClient.invalidateQueries({ queryKey: ["openwa-status"] });
			setChanges({});
			if (res?.webhookSync?.synced) {
				toast.success(`Konfigurasi disimpan · ${res.webhookSync.message}`);
			} else if (res?.webhookSync && !res.webhookSync.synced) {
				toast.success("Konfigurasi sistem berhasil disimpan");
				toast.warning(`Webhook OpenWA: ${res.webhookSync.message}`);
			} else {
				toast.success("Konfigurasi sistem berhasil disimpan");
			}
		},
		onError: (err: { response?: { data?: { message?: string } } }) => {
			toast.error(err.response?.data?.message || "Gagal menyimpan konfigurasi");
		},
	});

	const syncWebhookMutation = useMutation({
		mutationFn: async (webhookUrl?: string) => {
			return (
				await api.post("/openwa/sync-webhook", {
					webhookUrl: webhookUrl?.trim() || undefined,
				})
			).data as { synced: boolean; message: string };
		},
		onSuccess: (res) => {
			queryClient.invalidateQueries({ queryKey: ["settings"] });
			queryClient.invalidateQueries({ queryKey: ["openwa-status"] });
			if (res.synced) {
				toast.success(res.message);
			} else {
				toast.warning(res.message);
			}
		},
		onError: (err: { response?: { data?: { message?: string } } }) => {
			toast.error(
				err.response?.data?.message || "Gagal menyinkronkan webhook OpenWA",
			);
		},
	});

	const testWaMutation = useMutation({
		mutationFn: async (to: string) => {
			return (await api.post("/openwa/test", { to })).data;
		},
		onSuccess: () => {
			toast.success("Pesan uji WhatsApp (OpenWA) berhasil dikirim");
		},
		onError: (err: { response?: { data?: { message?: string } } }) => {
			toast.error(
				err.response?.data?.message || "Gagal mengirim pesan uji OpenWA",
			);
		},
	});

	return (
		<div className="page-shell space-y-6">
			{/* Level 1: Page Header */}
			<PageHeader
				title="Konfigurasi Sistem"
				description="Pengaturan identitas instansi, integrasi WhatsApp (OpenWA), bot Telegram, hari libur nasional, dan otomasi notifikasi."
				action={
					<Button
						variant="primary"
						size="sm"
						onClick={() => saveMutation.mutate(form)}
						disabled={saveMutation.isPending}
						className="gap-1.5"
					>
						{saveMutation.isPending ? (
							<Loader2 className="h-4 w-4 animate-spin" />
						) : (
							<Save className="h-4 w-4" />
						)}
						Simpan Konfigurasi
					</Button>
				}
			/>

			{/* 2-Column Single-Route Layout */}
			<div className="grid grid-cols-1 md:grid-cols-12 gap-6">
				{/* Left Column: Category Tabs (4 cols) */}
				<div className="md:col-span-4 rounded-[8px] border border-border bg-card p-2 space-y-1 h-fit">
					<button
						type="button"
						onClick={() => setActiveTab("institution")}
						className={cn(
							"flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-xs font-semibold text-left transition-colors border",
							activeTab === "institution"
								? "border-primary bg-primary text-primary-foreground"
								: "border-transparent text-foreground hover:bg-muted",
						)}
					>
						<Building2 className="h-4 w-4 shrink-0" />
						<div>
							<p>Identitas Instansi</p>
							<span
								className={cn(
									"text-[10px] font-mono",
									activeTab === "institution"
										? "text-primary-foreground/80"
										: "text-muted-foreground",
								)}
							>
								Nama faskes di portal &amp; login
							</span>
						</div>
					</button>

					<button
						type="button"
						onClick={() => setActiveTab("whatsapp")}
						className={cn(
							"flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-xs font-semibold text-left transition-colors border",
							activeTab === "whatsapp"
								? "border-primary bg-primary text-primary-foreground"
								: "border-transparent text-foreground hover:bg-muted",
						)}
					>
						<MessageCircle className="h-4 w-4 shrink-0" />
						<div>
							<p>Integrasi WhatsApp (OpenWA)</p>
							<span
								className={cn(
									"text-[10px] font-mono",
									activeTab === "whatsapp"
										? "text-primary-foreground/80"
										: "text-muted-foreground",
								)}
							>
								Easy API, Grup Admin &amp; Bot 2-Arah
							</span>
						</div>
					</button>

					<button
						type="button"
						onClick={() => setActiveTab("telegram")}
						className={cn(
							"flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-xs font-semibold text-left transition-colors border",
							activeTab === "telegram"
								? "border-primary bg-primary text-primary-foreground"
								: "border-transparent text-foreground hover:bg-muted",
						)}
					>
						<Bot className="h-4 w-4 shrink-0" />
						<div>
							<p>Integrasi Telegram Bot</p>
							<span
								className={cn(
									"text-[10px] font-mono",
									activeTab === "telegram"
										? "text-primary-foreground/80"
										: "text-muted-foreground",
								)}
							>
								Token bot &amp; Chat ID grup
							</span>
						</div>
					</button>

					<button
						type="button"
						onClick={() => setActiveTab("holiday")}
						className={cn(
							"flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-xs font-semibold text-left transition-colors border",
							activeTab === "holiday"
								? "border-primary bg-primary text-primary-foreground"
								: "border-transparent text-foreground hover:bg-muted",
						)}
					>
						<Calendar className="h-4 w-4 shrink-0" />
						<div>
							<p>API Hari Libur Nasional</p>
							<span
								className={cn(
									"text-[10px] font-mono",
									activeTab === "holiday"
										? "text-primary-foreground/80"
										: "text-muted-foreground",
								)}
							>
								Sumber sinkronisasi otomatis
							</span>
						</div>
					</button>

					<button
						type="button"
						onClick={() => setActiveTab("notify")}
						className={cn(
							"flex w-full items-center gap-2.5 rounded-[6px] px-3 py-2.5 text-xs font-semibold text-left transition-colors border",
							activeTab === "notify"
								? "border-primary bg-primary text-primary-foreground"
								: "border-transparent text-foreground hover:bg-muted",
						)}
					>
						<Bell className="h-4 w-4 shrink-0" />
						<div>
							<p>Preferensi Notifikasi</p>
							<span
								className={cn(
									"text-[10px] font-mono",
									activeTab === "notify"
										? "text-primary-foreground/80"
										: "text-muted-foreground",
								)}
							>
								Pemicu pesan WA &amp; Telegram
							</span>
						</div>
					</button>
				</div>

				{/* Right Column: Panel Content (8 cols) */}
				<div className="md:col-span-8 rounded-[8px] border border-border bg-card p-6">
					{activeTab === "institution" && (
						<div className="space-y-5">
							<div className="border-b border-border/60 pb-3">
								<h3 className="text-sm font-bold text-foreground">
									Identitas Instansi
								</h3>
								<p className="text-xs text-muted-foreground">
									Nama instansi yang ditampilkan pada landing page publik,
									portal cek mandiri pegawai, dan halaman login operator.
								</p>
							</div>

							<div className="space-y-1.5">
								<label
									htmlFor="institution-name"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Nama Instansi / Puskesmas
								</label>
								<Input
									id="institution-name"
									value={form.INSTITUTION_NAME}
									onChange={(e) =>
										setChanges({
											...changes,
											INSTITUTION_NAME: e.target.value,
										})
									}
									placeholder="Contoh: UPTD Puskesmas Kecamatan Sukamaju"
								/>
								<p className="text-[11px] text-muted-foreground">
									Perubahan langsung tampil di halaman utama dan layar masuk
									setelah disimpan.
								</p>
							</div>
						</div>
					)}

					{activeTab === "whatsapp" && (
						<div className="space-y-5">
							<div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3">
								<div>
									<h3 className="text-sm font-bold text-foreground">
										Integrasi WhatsApp (OpenWA Easy API)
									</h3>
									<p className="text-xs text-muted-foreground">
										Hubungkan ke service container OpenWA (
										<code>openwa/wa-automate</code>) untuk notifikasi realtime,
										pengingat belum absen, status cuti, dan bot interaktif dua
										arah.
									</p>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() =>
											syncWebhookMutation.mutate(form.OPENWA_WEBHOOK_URL)
										}
										disabled={syncWebhookMutation.isPending}
										className="gap-1.5 text-xs"
									>
										{syncWebhookMutation.isPending ? (
											<Loader2 className="h-3.5 w-3.5 animate-spin" />
										) : (
											<RefreshCw className="h-3.5 w-3.5" />
										)}
										Sinkronkan Webhook
									</Button>
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={() => void refetchWaStatus()}
										disabled={checkingWa}
										className="gap-1.5 text-xs"
									>
										<RefreshCw
											className={cn(
												"h-3.5 w-3.5",
												checkingWa && "animate-spin",
											)}
										/>
										Cek Status
									</Button>
								</div>
							</div>

							{openWaStatus && (
								<div
									className={cn(
										"flex items-start gap-2.5 rounded-[6px] border p-3 text-xs",
										openWaStatus.connected
											? "border-emerald-200 bg-emerald-50 text-emerald-900"
											: "border-amber-200 bg-amber-50 text-amber-900",
									)}
								>
									{openWaStatus.connected ? (
										<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
									) : (
										<XCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
									)}
									<div className="space-y-1.5 flex-1">
										<p className="font-semibold">{openWaStatus.message}</p>
										{openWaStatus.hostNumber && (
											<p className="font-mono text-[11px] opacity-80">
												Nomor Host: {openWaStatus.hostNumber}
											</p>
										)}
										{openWaStatus.webhook && (
											<p className="font-mono text-[11px] opacity-90">
												Webhook Bot 2-Arah:{" "}
												<span className="font-semibold">
													{openWaStatus.webhook.registered
														? "Terdaftar Otomatis"
														: "Belum Terdaftar"}
												</span>
												{openWaStatus.webhook.url
													? ` (${openWaStatus.webhook.url})`
													: ""}
											</p>
										)}
										{openWaStatus.sessions &&
											openWaStatus.sessions.length > 0 && (
												<div className="pt-1 flex flex-wrap gap-1.5">
													{openWaStatus.sessions.map((s) => (
														<button
															key={s.id}
															type="button"
															onClick={() =>
																setChanges({
																	...changes,
																	OPENWA_SESSION_ID: s.id,
																})
															}
															className="rounded border border-current/25 bg-white/70 px-2 py-0.5 font-mono text-[10px] hover:bg-white transition-colors"
															title="Klik untuk memakai Session ID ini"
														>
															{s.name || s.id.slice(0, 8)} · {s.status}
														</button>
													))}
												</div>
											)}
									</div>
								</div>
							)}

							<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
								<input
									type="checkbox"
									checked={form.OPENWA_ENABLED === "true"}
									onChange={(e) =>
										setChanges({
											...changes,
											OPENWA_ENABLED: e.target.checked ? "true" : "false",
										})
									}
									className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
								/>
								<div className="flex flex-col">
									<span className="text-xs font-bold text-foreground">
										Aktifkan Integrasi WhatsApp (OpenWA)
									</span>
									<span className="text-xs text-muted-foreground">
										Kirim notifikasi &amp; tanggapi pesan bot masuk melalui
										server OpenWA Easy API.
									</span>
								</div>
							</label>

							<div className="space-y-4">
								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div className="space-y-1.5">
										<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
											URL Server OpenWA
										</label>
										<Input
											value={form.OPENWA_API_URL}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_API_URL: e.target.value,
												})
											}
											placeholder="Contoh: http://localhost:2785 atau https://openwa.domain.com"
											className="font-mono text-xs"
										/>
										<p className="text-[11px] text-muted-foreground">
											Mendukung OpenWA Gateway (<code>/api/sessions</code>)
											maupun Easy API legacy.
										</p>
									</div>

									<div className="space-y-1.5">
										<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
											Session ID (UUID OpenWA — Opsional)
										</label>
										<Input
											value={form.OPENWA_SESSION_ID}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_SESSION_ID: e.target.value,
												})
											}
											placeholder="Kosongkan untuk auto-detect sesi aktif"
											className="font-mono text-xs"
										/>
										<p className="text-[11px] text-muted-foreground">
											Biarkan kosong untuk deteksi sesi <code>ready</code>{" "}
											otomatis dari OpenWA, atau isi UUID / nama sesi.
										</p>
									</div>
								</div>

								<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
									<div className="space-y-1.5">
										<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
											OpenWA API Key
										</label>
										<Input
											type="password"
											value={form.OPENWA_API_KEY}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_API_KEY: e.target.value,
												})
											}
											placeholder="Header X-API-Key dari dashboard OpenWA"
											className="font-mono text-xs"
										/>
									</div>

									<div className="space-y-1.5">
										<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
											Webhook Secret (Bot 2-Arah — Otomatis)
										</label>
										<Input
											type="password"
											value={form.OPENWA_WEBHOOK_SECRET}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_WEBHOOK_SECRET: e.target.value,
												})
											}
											placeholder="Kosongkan agar dibuat otomatis saat sinkronisasi"
											className="font-mono text-xs"
										/>
									</div>
								</div>

								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										URL Webhook Aplikasi (Otomatis)
									</label>
									<Input
										value={form.OPENWA_WEBHOOK_URL}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_WEBHOOK_URL: e.target.value,
											})
										}
										placeholder="Kosongkan untuk auto-detect: https://domain-anda.com/api/webhooks/openwa"
										className="font-mono text-xs"
									/>
									<p className="text-[11px] text-muted-foreground">
										Didaftarkan otomatis ke OpenWA Gateway saat{" "}
										<strong>Simpan Konfigurasi</strong> maupun saat worker
										berjalan (event <code>message.received</code> + verifikasi
										HMAC <code>X-OpenWA-Signature</code>). Isi manual hanya jika
										OpenWA mengakses server ini lewat alamat internal berbeda.
									</p>
								</div>

								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										ID Grup Admin / Nomor Tujuan Grup
									</label>
									<Input
										value={form.OPENWA_GROUP_ID}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_GROUP_ID: e.target.value,
											})
										}
										placeholder="Contoh: 120363012345678901@g.us atau 6281234567890"
										className="font-mono text-xs"
									/>
									<p className="text-[11px] text-muted-foreground">
										Gunakan format <code>...@g.us</code> untuk grup WA atau
										nomor HP (<code>628...</code>) untuk admin tunggal.
									</p>
								</div>

								<div className="border-t border-border/60 pt-4 space-y-2">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										Uji Kirim Pesan WhatsApp
									</label>
									<div className="flex flex-col sm:flex-row gap-2">
										<Input
											value={testPhone}
											onChange={(e) => setTestPhone(e.target.value)}
											placeholder={
												form.OPENWA_GROUP_ID ||
												"Nomor tujuan (0812... / 628... / ...@g.us)"
											}
											className="font-mono text-xs"
										/>
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => {
												const target = testPhone.trim() || form.OPENWA_GROUP_ID;
												if (!target) {
													toast.error("Masukkan nomor atau ID grup tujuan");
													return;
												}
												testWaMutation.mutate(target);
											}}
											disabled={testWaMutation.isPending}
											className="gap-1.5 shrink-0"
										>
											{testWaMutation.isPending ? (
												<Loader2 className="h-3.5 w-3.5 animate-spin" />
											) : (
												<Send className="h-3.5 w-3.5" />
											)}
											Kirim Pesan Uji
										</Button>
									</div>
									<p className="text-[11px] text-muted-foreground">
										Simpan konfigurasi terlebih dahulu sebelum menekan Kirim
										Pesan Uji.
									</p>
								</div>

								{/* Proteksi Anti-Blokir WhatsApp */}
								<div className="border-t border-border/60 pt-5 space-y-4">
									<div className="flex items-center gap-2">
										<ShieldCheck className="h-4 w-4 text-emerald-600" />
										<div>
											<h4 className="text-xs font-bold text-foreground">
												Proteksi Anti-Blokir WhatsApp (Anti-Ban)
											</h4>
											<p className="text-[11px] text-muted-foreground">
												Mengatur antrean serial, jeda acak manusiawi, batas
												kuota per jam, cooldown batch, cache nomor tidak
												terdaftar, dan circuit breaker otomatis.
											</p>
										</div>
									</div>

									<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
										<input
											type="checkbox"
											checked={form.OPENWA_ANTIBAN_ENABLED === "true"}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_ANTIBAN_ENABLED: e.target.checked
														? "true"
														: "false",
												})
											}
											className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
										/>
										<div className="flex flex-col">
											<span className="text-xs font-bold text-foreground">
												Aktifkan Proteksi Anti-Blokir (Direkomendasikan)
											</span>
											<span className="text-xs text-muted-foreground">
												Mencegah pengiriman burst sekaligus yang sering memicu
												blokir otomatis dari WhatsApp.
											</span>
										</div>
									</label>

									<div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
										<div className="space-y-1">
											<label
												htmlFor="antiban-min-delay"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Jeda Min (detik)
											</label>
											<Input
												id="antiban-min-delay"
												type="number"
												min={1}
												max={120}
												value={form.OPENWA_ANTIBAN_MIN_DELAY_SEC}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_MIN_DELAY_SEC: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-max-delay"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Jeda Maks (detik)
											</label>
											<Input
												id="antiban-max-delay"
												type="number"
												min={1}
												max={300}
												value={form.OPENWA_ANTIBAN_MAX_DELAY_SEC}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_MAX_DELAY_SEC: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-max-hour"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Batas / Jam
											</label>
											<Input
												id="antiban-max-hour"
												type="number"
												min={5}
												max={500}
												value={form.OPENWA_ANTIBAN_MAX_PER_HOUR}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_MAX_PER_HOUR: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-max-day"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Batas / Hari
											</label>
											<Input
												id="antiban-max-day"
												type="number"
												min={10}
												max={5000}
												value={form.OPENWA_ANTIBAN_MAX_PER_DAY}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_MAX_PER_DAY: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
										<div className="space-y-1">
											<label
												htmlFor="antiban-batch-size"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Ukuran Batch (pesan)
											</label>
											<Input
												id="antiban-batch-size"
												type="number"
												min={1}
												max={100}
												value={form.OPENWA_ANTIBAN_BATCH_SIZE}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_BATCH_SIZE: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
											<p className="text-[11px] text-muted-foreground">
												Cooldown setelah N pesan.
											</p>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-batch-pause"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Cooldown Batch (dtk)
											</label>
											<Input
												id="antiban-batch-pause"
												type="number"
												min={0}
												max={600}
												value={form.OPENWA_ANTIBAN_BATCH_PAUSE_SEC}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_BATCH_PAUSE_SEC: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
											<p className="text-[11px] text-muted-foreground">
												Istirahat antar batch.
											</p>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-recipient-cooldown"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Cooldown Penerima (dtk)
											</label>
											<Input
												id="antiban-recipient-cooldown"
												type="number"
												min={0}
												max={3600}
												value={form.OPENWA_ANTIBAN_RECIPIENT_COOLDOWN_SEC}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_RECIPIENT_COOLDOWN_SEC:
															e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
											<p className="text-[11px] text-muted-foreground">
												Cegah kirim dobel ke nomor sama.
											</p>
										</div>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-[6px] border border-border bg-muted/20 p-3">
										<div className="space-y-1">
											<label
												htmlFor="antiban-quiet-start"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Jam Tenang Mulai (WIB)
											</label>
											<Input
												id="antiban-quiet-start"
												type="time"
												value={form.OPENWA_ANTIBAN_QUIET_START}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_QUIET_START: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
										<div className="space-y-1">
											<label
												htmlFor="antiban-quiet-end"
												className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground font-mono"
											>
												Jam Tenang Selesai (WIB)
											</label>
											<Input
												id="antiban-quiet-end"
												type="time"
												value={form.OPENWA_ANTIBAN_QUIET_END}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_QUIET_END: e.target.value,
													})
												}
												className="h-8 font-mono text-xs"
											/>
										</div>
										<p className="sm:col-span-2 text-[11px] text-muted-foreground">
											Pesan pengingat otomatis ke WA pribadi tidak dikirim pada
											rentang Jam Tenang untuk menghindari laporan spam/blokir
											dari penerima.
										</p>
									</div>

									<div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
										<label className="flex items-start gap-2.5 rounded-[6px] p-2.5 border border-border cursor-pointer hover:bg-muted/30">
											<input
												type="checkbox"
												checked={form.OPENWA_ANTIBAN_CHECK_NUMBER === "true"}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_CHECK_NUMBER: e.target.checked
															? "true"
															: "false",
													})
												}
												className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
											/>
											<div className="flex flex-col">
												<span className="text-xs font-semibold text-foreground">
													Pre-Check Nomor WA
												</span>
												<span className="text-[11px] text-muted-foreground">
													Cek apakah nomor aktif di WA sebelum kirim (cache 7
													hari/24 jam).
												</span>
											</div>
										</label>

										<label className="flex items-start gap-2.5 rounded-[6px] p-2.5 border border-border cursor-pointer hover:bg-muted/30">
											<input
												type="checkbox"
												checked={form.OPENWA_ANTIBAN_TYPING === "true"}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_TYPING: e.target.checked
															? "true"
															: "false",
													})
												}
												className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
											/>
											<div className="flex flex-col">
												<span className="text-xs font-semibold text-foreground">
													Simulasi Mengetik
												</span>
												<span className="text-[11px] text-muted-foreground">
													Durasi mengetik proporsional dengan panjang pesan
													(1.2–4.5 dtk).
												</span>
											</div>
										</label>

										<label className="flex items-start gap-2.5 rounded-[6px] p-2.5 border border-border cursor-pointer hover:bg-muted/30">
											<input
												type="checkbox"
												checked={form.OPENWA_ANTIBAN_VARIATION === "true"}
												onChange={(e) =>
													setChanges({
														...changes,
														OPENWA_ANTIBAN_VARIATION: e.target.checked
															? "true"
															: "false",
													})
												}
												className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
											/>
											<div className="flex flex-col">
												<span className="text-xs font-semibold text-foreground">
													Variasi Pesan Alami
												</span>
												<span className="text-[11px] text-muted-foreground">
													Sapaan &amp; kode referensi unik agar pesan tidak
													identik.
												</span>
											</div>
										</label>
									</div>
								</div>
							</div>
						</div>
					)}

					{activeTab === "telegram" && (
						<div className="space-y-5">
							<div className="border-b border-border/60 pb-3">
								<h3 className="text-sm font-bold text-foreground">
									Kredensial Bot Telegram
								</h3>
								<p className="text-xs text-muted-foreground">
									Bot akan digunakan untuk mengirim pesan presensi dan alert
									mesin secara otomatis.
								</p>
							</div>

							<div className="space-y-4">
								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										Bot Token
									</label>
									<Input
										type="password"
										value={form.TELEGRAM_TOKEN}
										onChange={(e) =>
											setChanges({ ...changes, TELEGRAM_TOKEN: e.target.value })
										}
										placeholder="Contoh: 123456789:ABCdefGhIJKlmNoPQRsTUVwxyZ"
										className="font-mono text-xs"
									/>
									<p className="text-[11px] text-muted-foreground">
										Diperoleh dari @BotFather saat membuat bot Telegram.
									</p>
								</div>

								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										Chat ID / Group ID
									</label>
									<Input
										value={form.TELEGRAM_CHAT_ID}
										onChange={(e) =>
											setChanges({
												...changes,
												TELEGRAM_CHAT_ID: e.target.value,
											})
										}
										placeholder="Contoh: -100123456789"
										className="font-mono text-xs"
									/>
									<p className="text-[11px] text-muted-foreground">
										ID grup atau channel penerima pesan.
									</p>
								</div>
							</div>
						</div>
					)}

					{activeTab === "holiday" && (
						<div className="space-y-5">
							<div className="border-b border-border/60 pb-3">
								<h3 className="text-sm font-bold text-foreground">
									Penyedia Kalender Libur
								</h3>
								<p className="text-xs text-muted-foreground">
									Endpoint API pihak ketiga untuk mengambil jadwal libur
									nasional Indonesia.
								</p>
							</div>

							<div className="space-y-4">
								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										Endpoint URL API
									</label>
									<Input
										value={form.HOLIDAY_API_URL}
										onChange={(e) =>
											setChanges({
												...changes,
												HOLIDAY_API_URL: e.target.value,
											})
										}
										placeholder="https://balasai.id/api/v1/holidays?year={year}"
										className="font-mono text-xs"
									/>
									<p className="text-[11px] text-muted-foreground">
										Biarkan kosong untuk menggunakan penyedia bawaan.
									</p>
								</div>

								<div className="space-y-1.5">
									<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
										API Key (Opsional)
									</label>
									<Input
										type="password"
										value={form.HOLIDAY_API_KEY}
										onChange={(e) =>
											setChanges({
												...changes,
												HOLIDAY_API_KEY: e.target.value,
											})
										}
										placeholder="Masukkan API key jika diperlukan penyedia"
										className="font-mono text-xs"
									/>
								</div>
							</div>
						</div>
					)}

					{activeTab === "notify" && (
						<div className="space-y-6">
							<div className="space-y-3">
								<div className="border-b border-border/60 pb-3">
									<h3 className="text-sm font-bold text-foreground">
										Otomasi Notifikasi WhatsApp (OpenWA)
									</h3>
									<p className="text-xs text-muted-foreground">
										Atur jenis pesan otomatis yang dikirim ke grup admin dan
										nomor WhatsApp masing-masing pegawai.
									</p>
								</div>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.OPENWA_NOTIFY_ATTENDANCE_GROUP === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_NOTIFY_ATTENDANCE_GROUP: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Notifikasi Presensi ke Grup Admin (WA)
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim pesan ke grup WA setiap kali pegawai check-in atau
											check-out.
										</span>
									</div>
								</label>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.OPENWA_NOTIFY_ATTENDANCE_EMPLOYEE === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_NOTIFY_ATTENDANCE_EMPLOYEE: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Konfirmasi Presensi Pribadi ke WA Pegawai
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim konfirmasi instan langsung ke nomor WhatsApp pegawai
											yang terdaftar.
										</span>
									</div>
								</label>

								<div className="rounded-[6px] p-3 border border-border space-y-3">
									<label className="flex items-start gap-3 cursor-pointer">
										<input
											type="checkbox"
											checked={form.OPENWA_NOTIFY_MISSING_CLOCKIN === "true"}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_NOTIFY_MISSING_CLOCKIN: e.target.checked
														? "true"
														: "false",
												})
											}
											className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
										/>
										<div className="flex flex-col">
											<span className="text-xs font-bold text-foreground">
												Pengingat Lupa Absen Masuk (Sesuai Jadwal Shift)
											</span>
											<span className="text-xs text-muted-foreground">
												Kirim pengingat otomatis ke WA pegawai yang terjadwal
												shift hari ini tetapi belum absen masuk. Shift pagi
												mengikuti jam di bawah (setelah toleransi), sedangkan
												shift siang/malam mengikuti jam masuk + toleransi
												masing-masing shift (melewati hari libur &amp; cuti
												disetujui).
											</span>
										</div>
									</label>
									<div className="pl-7 flex items-center gap-3">
										<label
											htmlFor="openwa-reminder-time"
											className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground"
										>
											Jam Pengingat Pagi (WIB):
										</label>
										<Input
											id="openwa-reminder-time"
											type="time"
											value={form.OPENWA_REMINDER_TIME}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_REMINDER_TIME: e.target.value,
												})
											}
											className="w-32 h-8 font-mono text-xs"
										/>
									</div>
								</div>

								<div className="rounded-[6px] p-3 border border-border space-y-3">
									<label className="flex items-start gap-3 cursor-pointer">
										<input
											type="checkbox"
											checked={form.OPENWA_NOTIFY_MISSING_CLOCKOUT === "true"}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_NOTIFY_MISSING_CLOCKOUT: e.target.checked
														? "true"
														: "false",
												})
											}
											className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
										/>
										<div className="flex flex-col">
											<span className="text-xs font-bold text-foreground">
												Pengingat Lupa Absen Pulang (Sesuai Jadwal Shift)
											</span>
											<span className="text-xs text-muted-foreground">
												Kirim pengingat otomatis ke WA pribadi pegawai &amp;
												grup admin jika sudah absen masuk tetapi belum tercatat
												absen pulang sesuai rentang shift &amp; laporan
												(otomatis menyesuaikan jam pulang masing-masing shift
												dan melewati hari libur).
											</span>
										</div>
									</label>
									<div className="pl-7 flex items-center gap-3">
										<label
											htmlFor="openwa-clockout-reminder-time"
											className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground"
										>
											Jam Pengingat Pulang (WIB):
										</label>
										<Input
											id="openwa-clockout-reminder-time"
											type="time"
											value={form.OPENWA_CLOCKOUT_REMINDER_TIME}
											onChange={(e) =>
												setChanges({
													...changes,
													OPENWA_CLOCKOUT_REMINDER_TIME: e.target.value,
												})
											}
											className="w-32 h-8 font-mono text-xs"
										/>
									</div>
								</div>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.OPENWA_NOTIFY_DAILY_REPORT === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_NOTIFY_DAILY_REPORT: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Rekap Akhir Hari &amp; Peringatan Anomali (WA)
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim rekap kehadiran akhir hari (17:30 WIB), peringatan
											anomali dini hari, dan kapasitas memori mesin ke grup WA.
										</span>
									</div>
								</label>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.OPENWA_NOTIFY_LEAVE === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_NOTIFY_LEAVE: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Notifikasi Pengajuan &amp; Status Cuti (WA)
										</span>
										<span className="text-xs text-muted-foreground">
											Beritahu grup admin saat ada pengajuan cuti baru dan
											kabari pegawai saat cuti disetujui/ditolak.
										</span>
									</div>
								</label>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.OPENWA_NOTIFY_DEVICE_OFFLINE === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												OPENWA_NOTIFY_DEVICE_OFFLINE: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Alert Terminal Offline (WA)
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim peringatan ke grup WA jika mesin fingerprint ADMS
											terputus.
										</span>
									</div>
								</label>
							</div>

							<div className="space-y-3 pt-2">
								<div className="border-b border-border/60 pb-3">
									<h3 className="text-sm font-bold text-foreground">
										Otomasi Notifikasi Telegram
									</h3>
									<p className="text-xs text-muted-foreground">
										Pilih peristiwa operasional apa saja yang dikirimkan ke grup
										Telegram.
									</p>
								</div>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.TELEGRAM_NOTIFY_ATTENDANCE === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												TELEGRAM_NOTIFY_ATTENDANCE: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Notifikasi Presensi Pegawai (Telegram)
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim pesan instan setiap kali pegawai melakukan check-in
											atau check-out.
										</span>
									</div>
								</label>

								<label className="flex items-start gap-3 rounded-[6px] p-3 border border-border cursor-pointer hover:bg-muted/30">
									<input
										type="checkbox"
										checked={form.TELEGRAM_NOTIFY_DEVICE_OFFLINE === "true"}
										onChange={(e) =>
											setChanges({
												...changes,
												TELEGRAM_NOTIFY_DEVICE_OFFLINE: e.target.checked
													? "true"
													: "false",
											})
										}
										className="mt-0.5 h-4 w-4 cursor-pointer accent-primary rounded-[4px]"
									/>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											Alert Terminal Offline (Telegram)
										</span>
										<span className="text-xs text-muted-foreground">
											Kirim peringatan darurat jika salah satu terminal ADMS
											terputus dari jaringan.
										</span>
									</div>
								</label>
							</div>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
