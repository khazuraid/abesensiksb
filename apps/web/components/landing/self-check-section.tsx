"use client";

import {
	CalendarDays,
	CheckCircle2,
	Clock3,
	Eye,
	EyeOff,
	KeyRound,
	Loader2,
	RefreshCw,
	Search,
	ShieldCheck,
	UserCheck,
} from "lucide-react";
import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { PenaltyBreakdown } from "@/lib/pdf-design";
import { cn } from "@/lib/utils";

interface PublicEmployeeOption {
	id: number;
	name: string;
	department: string | null;
	position: string | null;
}

interface SelfCheckDay {
	date: string;
	isWorkDay: boolean;
	isHoliday: boolean;
	shiftName: string | null;
	clockIn: string | null;
	clockOut: string | null;
	status: string;
	lateMinutes: number;
	earlyOutMinutes: number;
}

interface SelfCheckResult {
	institutionName: string;
	employee: PublicEmployeeOption;
	today: {
		date: string;
		status: string;
		isWorkDay: boolean;
		isHoliday: boolean;
		shiftName: string | null;
		shiftStart: string | null;
		shiftEnd: string | null;
		clockIn: string | null;
		clockOut: string | null;
		lateMinutes: number;
		earlyOutMinutes: number;
	};
	shifts: Array<{
		id: number;
		name: string;
		startTime: string;
		endTime: string;
		isOvernight: boolean;
		isFlexible: boolean;
		daysOfWeek: number[];
	}>;
	monthlyRecap: {
		month: number;
		year: number;
		totalPresent: number;
		totalLate: number;
		totalAbsent: number;
		totalLeave: number;
		penalty: PenaltyBreakdown;
		days: SelfCheckDay[];
	};
}

const WIB_TIMEZONE = "Asia/Jakarta";
const DAY_NAMES = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const MONTHS = [
	"Januari",
	"Februari",
	"Maret",
	"April",
	"Mei",
	"Juni",
	"Juli",
	"Agustus",
	"September",
	"Oktober",
	"November",
	"Desember",
];

function getTodayWibParts() {
	const parts = new Intl.DateTimeFormat("en-CA", {
		timeZone: WIB_TIMEZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date());
	const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
	return {
		year: Number(map.year),
		month: Number(map.month),
		day: Number(map.day),
	};
}

function formatDateId(dateStr: string) {
	const [y, m, d] = dateStr.split("-").map(Number);
	if (!y || !m || !d) return dateStr;
	return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).toLocaleDateString("id-ID", {
		timeZone: WIB_TIMEZONE,
		weekday: "short",
		day: "2-digit",
		month: "short",
	});
}

function statusMeta(entry: {
	status: string;
	isWorkDay: boolean;
	isHoliday: boolean;
}): {
	label: string;
	variant: "success" | "warning" | "destructive" | "info" | "default";
} {
	if (entry.isHoliday) return { label: "LIBUR NASIONAL", variant: "default" };
	if (!entry.isWorkDay && entry.status === "OFF")
		return { label: "HARI LIBUR", variant: "default" };
	switch (entry.status) {
		case "PRESENT":
			return { label: "HADIR TEPAT", variant: "success" };
		case "LATE":
			return { label: "TERLAMBAT", variant: "warning" };
		case "EARLY_OUT":
			return { label: "PULANG CEPAT", variant: "warning" };
		case "LEAVE":
			return { label: "CUTI / IZIN", variant: "info" };
		case "ABSENT":
			return { label: "ALPA", variant: "destructive" };
		case "IN_PROGRESS":
			return { label: "BELUM HADIR", variant: "default" };
		default:
			return { label: "TERJADWAL", variant: "default" };
	}
}

export function SelfCheckSection() {
	const todayWib = React.useMemo(() => getTodayWibParts(), []);
	const [searchQuery, setSearchQuery] = React.useState("");
	const [employees, setEmployees] = React.useState<PublicEmployeeOption[]>([]);
	const [isSearching, setIsSearching] = React.useState(false);
	const [selectedEmployee, setSelectedEmployee] =
		React.useState<PublicEmployeeOption | null>(null);
	const [employeeCode, setEmployeeCode] = React.useState("");
	const [showCode, setShowCode] = React.useState(false);
	const [verifying, setVerifying] = React.useState(false);
	const [error, setError] = React.useState("");
	const [result, setResult] = React.useState<SelfCheckResult | null>(null);
	const [selectedMonth, setSelectedMonth] = React.useState(todayWib.month);
	const [selectedYear, setSelectedYear] = React.useState(todayWib.year);

	React.useEffect(() => {
		let cancelled = false;
		const timer = window.setTimeout(async () => {
			setIsSearching(true);
			try {
				const res = await fetch(
					`/api/public/self-check/employees?q=${encodeURIComponent(searchQuery.trim())}`,
				);
				if (!res.ok) throw new Error("fetch failed");
				const body = (await res.json()) as { data?: PublicEmployeeOption[] };
				if (!cancelled) setEmployees(body.data ?? []);
			} catch {
				if (!cancelled) setEmployees([]);
			} finally {
				if (!cancelled) setIsSearching(false);
			}
		}, 180);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [searchQuery]);

	const fetchSelfCheck = React.useCallback(
		async (
			emp: PublicEmployeeOption,
			code: string,
			month: number,
			year: number,
		) => {
			setVerifying(true);
			setError("");
			try {
				const res = await fetch("/api/public/self-check/verify", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						employeeId: emp.id,
						employeeCode: code.trim(),
						month,
						year,
					}),
				});
				const body = await res.json();
				if (!res.ok) {
					setError(
						body?.message ||
							"NIP / kode pegawai tidak cocok. Silakan periksa kembali.",
					);
					return;
				}
				setResult(body as SelfCheckResult);
			} catch {
				setError("Gagal terhubung ke server. Silakan coba lagi.");
			} finally {
				setVerifying(false);
			}
		},
		[],
	);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		if (!selectedEmployee) {
			setError("Pilih nama pegawai terlebih dahulu.");
			return;
		}
		if (!employeeCode.trim()) {
			setError("Masukkan NIP / kode pegawai untuk verifikasi.");
			return;
		}
		void fetchSelfCheck(
			selectedEmployee,
			employeeCode,
			selectedMonth,
			selectedYear,
		);
	};

	const handlePeriodChange = (month: number, year: number) => {
		setSelectedMonth(month);
		setSelectedYear(year);
		if (result && selectedEmployee && employeeCode.trim()) {
			void fetchSelfCheck(selectedEmployee, employeeCode, month, year);
		}
	};

	const resetSession = () => {
		setResult(null);
		setEmployeeCode("");
		setError("");
	};

	const todayBadge = result ? statusMeta(result.today) : null;

	return (
		<section
			id="cek-mandiri"
			className="scroll-mt-20 border-t border-border bg-card/50 py-14 sm:py-16"
		>
			<div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-6">
				<div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
					<div>
						<p className="text-[11px] font-mono font-semibold uppercase tracking-wider text-primary">
							Portal Pegawai Mandiri
						</p>
						<h2 className="mt-1 text-xl font-bold tracking-tight text-foreground sm:text-2xl">
							Cek Status Kehadiran &amp; Rekap Bulanan
						</h2>
						<p className="mt-1 text-sm text-muted-foreground">
							Cari nama Anda dan verifikasi dengan NIP / kode pegawai untuk
							melihat log hari ini, jadwal shift, dan rekap bulanan (WIB).
						</p>
					</div>
					{result && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={resetSession}
							className="self-start sm:self-auto gap-1.5"
						>
							<RefreshCw className="h-3.5 w-3.5" />
							Ganti Pegawai
						</Button>
					)}
				</div>

				{!result ? (
					<div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
						<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-7 space-y-4">
							<div className="flex items-center justify-between gap-2 border-b border-border/60 pb-3">
								<div className="flex items-center gap-2">
									<span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-primary-subtle font-mono text-xs font-bold text-primary">
										1
									</span>
									<h3 className="text-sm font-bold text-foreground">
										Pilih Nama Pegawai
									</h3>
								</div>
								<span className="text-[11px] font-mono text-muted-foreground tabular-nums">
									{isSearching ? "Mencari..." : `${employees.length} hasil`}
								</span>
							</div>

							<div className="relative">
								<Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
								<Input
									type="search"
									value={searchQuery}
									onChange={(e) => setSearchQuery(e.target.value)}
									placeholder="Ketik nama atau unit/poli pegawai..."
									className="pl-9 text-sm"
									aria-label="Cari nama pegawai"
								/>
							</div>

							<div className="max-h-64 overflow-y-auto divide-y divide-border/70 rounded-[6px] border border-border">
								{employees.length === 0 ? (
									<div className="p-6 text-center text-xs text-muted-foreground">
										{isSearching
											? "Memuat daftar pegawai..."
											: "Tidak ada nama pegawai yang cocok."}
									</div>
								) : (
									employees.map((emp) => {
										const isSelected = selectedEmployee?.id === emp.id;
										return (
											<button
												key={emp.id}
												type="button"
												onClick={() => {
													setSelectedEmployee(emp);
													setError("");
												}}
												className={cn(
													"flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/20",
													isSelected
														? "bg-primary-subtle/80"
														: "bg-card hover:bg-muted/40",
												)}
											>
												<div className="min-w-0">
													<p className="truncate text-sm font-semibold text-foreground">
														{emp.name}
													</p>
													<p className="truncate text-xs text-muted-foreground">
														{[emp.department, emp.position]
															.filter(Boolean)
															.join(" · ") || "Pegawai Aktif"}
													</p>
												</div>
												{isSelected && (
													<CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />
												)}
											</button>
										);
									})
								)}
							</div>
						</div>

						<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-5 flex flex-col justify-between space-y-4">
							<div className="space-y-4">
								<div className="flex items-center gap-2 border-b border-border/60 pb-3">
									<span className="flex h-6 w-6 items-center justify-center rounded-[6px] bg-primary-subtle font-mono text-xs font-bold text-primary">
										2
									</span>
									<h3 className="text-sm font-bold text-foreground">
										Verifikasi NIP / Kode Pegawai
									</h3>
								</div>

								{selectedEmployee ? (
									<div className="flex items-center gap-2.5 rounded-[6px] border border-primary/20 bg-primary-subtle/60 px-3 py-2.5">
										<UserCheck className="h-4 w-4 shrink-0 text-primary" />
										<div className="min-w-0">
											<p className="truncate text-xs font-bold text-foreground">
												{selectedEmployee.name}
											</p>
											<p className="truncate text-[11px] text-muted-foreground">
												{selectedEmployee.department || "Pegawai Aktif"}
											</p>
										</div>
									</div>
								) : (
									<div className="rounded-[6px] border border-dashed border-border bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
										Pilih nama Anda pada daftar di samping terlebih dahulu.
									</div>
								)}

								{error && (
									<div
										role="alert"
										className="rounded-[6px] border border-[#fecaca] bg-[#fef2f2] px-3 py-2 text-xs font-medium text-[#b91c1c]"
									>
										{error}
									</div>
								)}

								<form onSubmit={handleSubmit} className="space-y-3.5">
									<div className="space-y-1.5">
										<label
											htmlFor="self-check-code"
											className="text-[11px] font-mono font-semibold uppercase tracking-wider text-muted-foreground"
										>
											NIP / Kode Pegawai
										</label>
										<div className="relative">
											<KeyRound className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
											<Input
												id="self-check-code"
												type={showCode ? "text" : "password"}
												autoComplete="off"
												disabled={!selectedEmployee || verifying}
												value={employeeCode}
												onChange={(e) => setEmployeeCode(e.target.value)}
												placeholder="Masukkan NIP atau kode mesin"
												className="pl-9 pr-10 font-mono text-sm"
											/>
											<button
												type="button"
												onClick={() => setShowCode((v) => !v)}
												aria-label={
													showCode ? "Sembunyikan NIP" : "Tampilkan NIP"
												}
												className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-[4px] p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
											>
												{showCode ? (
													<EyeOff className="h-4 w-4" />
												) : (
													<Eye className="h-4 w-4" />
												)}
											</button>
										</div>
									</div>

									<Button
										type="submit"
										variant="primary"
										disabled={!selectedEmployee || verifying}
										className="w-full h-10 gap-2 text-sm font-semibold"
									>
										{verifying ? (
											<>
												<Loader2 className="h-4 w-4 animate-spin" />
												Memeriksa...
											</>
										) : (
											<>
												<ShieldCheck className="h-4 w-4" />
												Lihat Status &amp; Rekap
											</>
										)}
									</Button>
								</form>
							</div>

							<p className="border-t border-border pt-3 text-[11px] leading-relaxed text-muted-foreground">
								Portal ini hanya menampilkan status kehadiran, jadwal shift, dan
								rekap bulanan Anda. Nominal Jasa Pelayanan (Jaspel) dan foto
								pribadi tidak ditampilkan di halaman publik.
							</p>
						</div>
					</div>
				) : (
					<div className="space-y-5">
						<div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
							<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-7 space-y-4">
								<div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3">
									<div>
										<p className="text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
											Status Hari Ini · {formatDateId(result.today.date)}
										</p>
										<h3 className="text-lg font-bold text-foreground">
											{result.employee.name}
										</h3>
										<p className="text-xs text-muted-foreground">
											{[result.employee.department, result.employee.position]
												.filter(Boolean)
												.join(" · ") || "Pegawai Aktif"}
										</p>
									</div>
									{todayBadge && (
										<Badge
											variant={todayBadge.variant}
											className="font-mono text-[11px]"
										>
											{todayBadge.label}
										</Badge>
									)}
								</div>

								<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
									<div className="rounded-[6px] border border-border bg-muted/30 p-3">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Jam Masuk (WIB)
										</p>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground">
											{result.today.clockIn ?? "—"}
										</p>
									</div>
									<div className="rounded-[6px] border border-border bg-muted/30 p-3">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Jam Pulang (WIB)
										</p>
										<p className="mt-1 font-mono text-xl font-bold tabular-nums text-foreground">
											{result.today.clockOut ?? "—"}
										</p>
									</div>
									<div className="col-span-2 sm:col-span-1 rounded-[6px] border border-border bg-muted/30 p-3">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Shift Hari Ini
										</p>
										<p className="mt-1 truncate text-sm font-semibold text-foreground">
											{result.today.shiftName ?? "Tidak dijadwalkan"}
										</p>
										{result.today.shiftStart && result.today.shiftEnd && (
											<p className="font-mono text-[11px] tabular-nums text-muted-foreground">
												{result.today.shiftStart} – {result.today.shiftEnd} WIB
											</p>
										)}
									</div>
								</div>
							</div>

							<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-5 space-y-3">
								<div className="flex items-center gap-2 border-b border-border/60 pb-2.5">
									<Clock3 className="h-4 w-4 text-primary" />
									<h3 className="text-sm font-bold text-foreground">
										Jadwal Shift Aktif
									</h3>
								</div>
								{result.shifts.length === 0 ? (
									<p className="text-xs text-muted-foreground">
										Belum ada jadwal shift aktif yang ditugaskan.
									</p>
								) : (
									<ul className="space-y-2.5">
										{result.shifts.map((shift) => (
											<li
												key={shift.id}
												className="rounded-[6px] border border-border bg-muted/25 p-3"
											>
												<div className="flex items-center justify-between gap-2">
													<span className="text-xs font-bold text-foreground">
														{shift.name}
													</span>
													<span className="font-mono text-xs font-semibold tabular-nums text-primary">
														{shift.startTime} – {shift.endTime}
													</span>
												</div>
												<p className="mt-1 text-[11px] font-mono text-muted-foreground">
													{shift.daysOfWeek
														.map((d) => DAY_NAMES[d] ?? String(d))
														.join(", ")}
												</p>
											</li>
										))}
									</ul>
								)}
							</div>
						</div>

						<div className="rounded-[8px] border border-border bg-card p-5 space-y-4">
							<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
								<div className="flex items-center gap-2">
									<CalendarDays className="h-4 w-4 text-primary" />
									<h3 className="text-sm font-bold text-foreground">
										Rekap Kehadiran Bulanan
									</h3>
								</div>
								<div className="flex items-center gap-2">
									<select
										aria-label="Pilih bulan rekap"
										value={selectedMonth}
										onChange={(e) =>
											handlePeriodChange(Number(e.target.value), selectedYear)
										}
										className="h-8 rounded-[6px] border border-border bg-card px-2.5 text-xs font-medium text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
									>
										{MONTHS.map((name, idx) => (
											<option key={name} value={idx + 1}>
												{name}
											</option>
										))}
									</select>
									<select
										aria-label="Pilih tahun rekap"
										value={selectedYear}
										onChange={(e) =>
											handlePeriodChange(selectedMonth, Number(e.target.value))
										}
										className="h-8 rounded-[6px] border border-border bg-card px-2.5 font-mono text-xs font-medium text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
									>
										{[todayWib.year - 1, todayWib.year, todayWib.year + 1].map(
											(y) => (
												<option key={y} value={y}>
													{y}
												</option>
											),
										)}
									</select>
								</div>
							</div>

							<div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
								<div className="rounded-[6px] border border-[#bbf7d0] bg-[#f0fdf4] p-3">
									<p className="text-[10px] font-mono uppercase tracking-wider text-[#15803d]">
										Hadir
									</p>
									<p className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-[#15803d]">
										{result.monthlyRecap.totalPresent}
									</p>
								</div>
								<div className="rounded-[6px] border border-[#fde68a] bg-[#fffbeb] p-3">
									<p className="text-[10px] font-mono uppercase tracking-wider text-[#b45309]">
										Terlambat
									</p>
									<p className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-[#b45309]">
										{result.monthlyRecap.totalLate}
									</p>
								</div>
								<div className="rounded-[6px] border border-[#bfdbfe] bg-[#eff6ff] p-3">
									<p className="text-[10px] font-mono uppercase tracking-wider text-[#1d4ed8]">
										Cuti / Izin
									</p>
									<p className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-[#1d4ed8]">
										{result.monthlyRecap.totalLeave}
									</p>
								</div>
								<div className="rounded-[6px] border border-[#fecaca] bg-[#fef2f2] p-3">
									<p className="text-[10px] font-mono uppercase tracking-wider text-[#b91c1c]">
										Alpa
									</p>
									<p className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-[#b91c1c]">
										{result.monthlyRecap.totalAbsent}
									</p>
								</div>
								<div className="col-span-2 sm:col-span-1 rounded-[6px] border border-[#fecdd3] bg-[#fff1f2] p-3">
									<p className="text-[10px] font-mono uppercase tracking-wider text-[#9f1239]">
										Total Potongan
									</p>
									<p className="mt-0.5 font-mono text-2xl font-bold tabular-nums text-[#9f1239]">
										{result.monthlyRecap.penalty.total}
										<span className="ml-1 text-xs font-medium">hr</span>
									</p>
								</div>
							</div>

							<div className="rounded-[6px] border border-[#fecdd3] bg-[#fff1f2]/60 p-3.5 space-y-2.5">
								<div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#fecdd3]/80 pb-2">
									<p className="text-xs font-semibold text-foreground">
										Rincian Potongan (Hari)
									</p>
									<p className="font-mono text-xs font-bold tabular-nums text-[#9f1239]">
										Total: {result.monthlyRecap.penalty.total} Hari
									</p>
								</div>
								<div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 text-xs">
									<div className="rounded-[6px] border border-border bg-card p-2.5">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Akumulasi Telat + PC
										</p>
										<p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-foreground">
											{result.monthlyRecap.penalty.penaltyMins} Hari
										</p>
										<p className="text-[10px] font-mono text-muted-foreground">
											{result.monthlyRecap.penalty.totalMins} mnt (
											{result.monthlyRecap.penalty.totalLateMins}m telat +{" "}
											{result.monthlyRecap.penalty.totalEarlyMins}m PC) ÷ 420
										</p>
									</div>
									<div className="rounded-[6px] border border-border bg-card p-2.5">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Lupa Absen
										</p>
										<p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-foreground">
											{result.monthlyRecap.penalty.penaltyPunch} Hari
										</p>
										<p className="text-[10px] font-mono text-muted-foreground">
											{result.monthlyRecap.penalty.missed}× tidak lengkap ÷ 2
										</p>
									</div>
									<div className="rounded-[6px] border border-border bg-card p-2.5">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Alpa
										</p>
										<p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#b91c1c]">
											{result.monthlyRecap.penalty.totalAbsent} Hari
										</p>
										<p className="text-[10px] font-mono text-muted-foreground">
											Tanpa keterangan
										</p>
									</div>
									<div className="rounded-[6px] border border-border bg-card p-2.5">
										<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
											Cuti / Izin
										</p>
										<p className="mt-0.5 font-mono text-sm font-bold tabular-nums text-[#1d4ed8]">
											{result.monthlyRecap.penalty.totalLeave} Hari
										</p>
										<p className="text-[10px] font-mono text-muted-foreground">
											Disetujui
										</p>
									</div>
								</div>
							</div>

							<div className="overflow-x-auto rounded-[6px] border border-border">
								<table className="w-full text-left text-xs">
									<thead className="border-b border-border bg-muted/40 text-[11px] font-mono uppercase tracking-wider text-muted-foreground">
										<tr>
											<th className="px-3 py-2.5">Tanggal</th>
											<th className="px-3 py-2.5">Shift</th>
											<th className="px-3 py-2.5">Masuk</th>
											<th className="px-3 py-2.5">Pulang</th>
											<th className="px-3 py-2.5 text-right">Status</th>
										</tr>
									</thead>
									<tbody className="divide-y divide-border/70">
										{result.monthlyRecap.days.map((day) => {
											const meta = statusMeta(day);
											const isToday = day.date === result.today.date;
											return (
												<tr
													key={day.date}
													className={cn(
														"transition-colors hover:bg-muted/30",
														isToday && "bg-primary-subtle/50",
													)}
												>
													<td className="whitespace-nowrap px-3 py-2 font-mono font-medium tabular-nums text-foreground">
														{formatDateId(day.date)}
													</td>
													<td className="px-3 py-2 text-muted-foreground">
														{day.shiftName ?? "—"}
													</td>
													<td className="px-3 py-2 font-mono tabular-nums text-foreground">
														{day.clockIn ?? "—"}
													</td>
													<td className="px-3 py-2 font-mono tabular-nums text-foreground">
														{day.clockOut ?? "—"}
													</td>
													<td className="px-3 py-2 text-right">
														<Badge
															variant={meta.variant}
															className="font-mono text-[10px]"
														>
															{meta.label}
														</Badge>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						</div>
					</div>
				)}
			</div>
		</section>
	);
}
