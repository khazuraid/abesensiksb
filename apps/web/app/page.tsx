import {
	Activity,
	ArrowRight,
	BellRing,
	Clock3,
	FileSpreadsheet,
	Fingerprint,
	LogIn,
	RefreshCw,
	ScrollText,
	ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { AdmsTelemetryFigure } from "@/components/figures/adms/figure";
import { SelfCheckSection } from "@/components/landing/self-check-section";
import { settings } from "@/lib/server/container";
import { DEFAULT_INSTITUTION_NAME } from "@/lib/server/services";

export const dynamic = "force-dynamic";

const FEATURES = [
	{
		icon: Fingerprint,
		title: "Sinkronisasi ADMS Real-Time",
		description:
			"Mesin sidik jari mendorong log kehadiran langsung via TCP/IP push ke server tanpa tarik manual.",
		tag: "PUSH TCP/IP",
	},
	{
		icon: RefreshCw,
		title: "Monitoring Log & Retry Otomatis",
		description:
			"Status mesin online/offline terpantau terus-menerus dengan antrean ulang otomatis saat jaringan pulih.",
		tag: "AUTO RETRY",
	},
	{
		icon: BellRing,
		title: "Notifikasi Telegram Instan",
		description:
			"Peringatan presensi pegawai dan deteksi perangkat terputus terkirim real-time ke grup pengelola.",
		tag: "BOT TELEGRAM",
	},
	{
		icon: FileSpreadsheet,
		title: "Rekap Kehadiran Siap Ekspor",
		description:
			"Kalkulasi tepat waktu, terlambat, shift malam, dan cuti otomatis siap unduh ke PDF & Excel resmi.",
		tag: "PDF & EXCEL",
	},
] as const;

async function getInstitutionLabel() {
	try {
		return await settings.getInstitutionName();
	} catch {
		return DEFAULT_INSTITUTION_NAME;
	}
}

export default async function LandingPage() {
	const institutionName = await getInstitutionLabel();

	return (
		<div className="min-h-dvh bg-background text-foreground flex flex-col">
			{/* 1. Thin Sticky Navbar */}
			<header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-sm">
				<div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
					<Link
						href="/"
						className="flex items-center gap-2.5 min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 rounded-[6px]"
					>
						<div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] border border-primary/20 bg-primary-subtle text-primary">
							<Clock3 className="h-4 w-4" />
						</div>
						<div className="min-w-0 leading-tight">
							<p className="truncate text-sm font-bold tracking-tight text-foreground">
								ADMS Presensi
							</p>
							<p className="truncate text-[10px] font-mono text-muted-foreground">
								{institutionName}
							</p>
						</div>
					</Link>

					<nav
						aria-label="Navigasi halaman utama"
						className="hidden items-center gap-1 md:flex"
					>
						<a
							href="#alur-kerja"
							className="rounded-[6px] px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						>
							Alur Kerja
						</a>
						<a
							href="#fitur"
							className="rounded-[6px] px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						>
							Fitur
						</a>
						<a
							href="#status-mesin"
							className="rounded-[6px] px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						>
							Status Mesin
						</a>
						<a
							href="#cek-mandiri"
							className="rounded-[6px] px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
						>
							Cek Mandiri
						</a>
					</nav>

					<div className="flex items-center gap-2 shrink-0">
						<a
							href="#cek-mandiri"
							className="inline-flex h-8 items-center rounded-[6px] border border-border bg-card px-2.5 text-xs font-medium text-foreground transition-[transform,background-color] duration-150 hover:bg-muted active:scale-[0.97] md:hidden"
						>
							Cek Mandiri
						</a>
						<Link
							href="/login"
							className="inline-flex h-8 items-center gap-1.5 rounded-[6px] bg-primary px-3 text-xs font-semibold text-primary-foreground transition-[transform,background-color] duration-150 hover:bg-primary/90 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
						>
							<LogIn className="h-3.5 w-3.5" />
							Masuk Portal
						</Link>
					</div>
				</div>
			</header>

			<main className="flex-1">
				{/* 2. Hero Section — Split Layout */}
				<section
					id="alur-kerja"
					className="scroll-mt-16 mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:py-14"
				>
					<div className="grid grid-cols-1 items-center gap-8 lg:grid-cols-12 lg:gap-10">
						{/* Left Column: Copy & Primary CTAs */}
						<div className="space-y-6 lg:col-span-5">
							<div className="inline-flex items-center gap-2 rounded-[6px] border border-border bg-card px-2.5 py-1 text-[11px] font-mono text-muted-foreground">
								<span className="h-1.5 w-1.5 rounded-full bg-[#16a34a]" />
								<span>absensi.kesling.biz.id</span>
								<span className="text-border">|</span>
								<span className="text-foreground font-medium">WIB · ADMS</span>
							</div>

							<div className="space-y-3">
								<h1 className="text-3xl font-bold leading-[1.15] tracking-tight text-foreground sm:text-4xl">
									Absensi Biometrik Real-Time &amp; Terpusat
								</h1>
								<p className="text-sm leading-relaxed text-muted-foreground sm:text-[15px]">
									Sinkronisasi otomatis dari mesin sidik jari melalui protokol
									ADMS TCP/IP langsung ke basis data instansi, dilengkapi
									notifikasi Telegram instan dan rekap shift harian tanpa proses
									manual.
								</p>
							</div>

							{/* Tactile CTAs (Emil Design Engineering press feedback) */}
							<div className="flex flex-wrap items-center gap-3">
								<Link
									href="/login"
									className="inline-flex h-10 items-center justify-center gap-2 rounded-[6px] bg-primary px-4 text-sm font-semibold text-primary-foreground transition-[transform,background-color] duration-150 hover:bg-primary/90 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25"
								>
									Masuk Portal
									<ArrowRight className="h-4 w-4" />
								</Link>
								<Link
									href="/logs"
									className="inline-flex h-10 items-center justify-center gap-2 rounded-[6px] border border-border bg-card px-4 text-sm font-semibold text-foreground transition-[transform,background-color,border-color] duration-150 hover:border-border-strong hover:bg-muted/60 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
								>
									<ScrollText className="h-4 w-4 text-muted-foreground" />
									Lihat Log Sistem
								</Link>
							</div>

							{/* Compact Machine Status Strip */}
							<div
								id="status-mesin"
								className="scroll-mt-20 grid grid-cols-3 gap-2.5 border-t border-border pt-5"
							>
								<div className="rounded-[6px] border border-border bg-card px-3 py-2">
									<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
										Protokol
									</p>
									<p className="mt-0.5 font-mono text-xs font-semibold text-foreground">
										ADMS Push
									</p>
								</div>
								<div className="rounded-[6px] border border-border bg-card px-3 py-2">
									<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
										Zona Waktu
									</p>
									<p className="mt-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
										UTC+7 WIB
									</p>
								</div>
								<div className="rounded-[6px] border border-border bg-card px-3 py-2">
									<p className="text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
										Status Link
									</p>
									<p className="mt-0.5 inline-flex items-center gap-1 font-mono text-xs font-semibold text-[#15803d]">
										<Activity className="h-3 w-3" />
										Aktif
									</p>
								</div>
							</div>
						</div>

						{/* Right Column: Interactive Isometric Anatomy Figure */}
						<div className="lg:col-span-7">
							<AdmsTelemetryFigure />
						</div>
					</div>
				</section>

				{/* 3. Metric / Feature Strip */}
				<section
					id="fitur"
					className="scroll-mt-20 border-t border-border bg-background py-10 sm:py-12"
				>
					<div className="mx-auto max-w-6xl px-4 sm:px-6 space-y-5">
						<div className="flex flex-wrap items-end justify-between gap-2">
							<div>
								<p className="text-[11px] font-mono font-semibold uppercase tracking-wider text-primary">
									Kapabilitas Operasional
								</p>
								<h2 className="mt-0.5 text-lg font-bold tracking-tight text-foreground sm:text-xl">
									Dirancang untuk Operasional Kehadiran Harian
								</h2>
							</div>
							<span className="inline-flex items-center gap-1.5 text-xs font-mono text-muted-foreground">
								<ShieldCheck className="h-3.5 w-3.5 text-primary" />
								On-Premise · Audit Trail Lengkap
							</span>
						</div>

						<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
							{FEATURES.map((item) => {
								const Icon = item.icon;
								return (
									<article
										key={item.title}
										className="flex flex-col justify-between rounded-[8px] border border-border bg-card p-4 transition-colors duration-150 hover:border-border-strong"
									>
										<div className="space-y-3">
											<div className="flex items-center justify-between gap-2">
												<div className="flex h-8 w-8 items-center justify-center rounded-[6px] border border-primary/20 bg-primary-subtle text-primary">
													<Icon className="h-4 w-4" />
												</div>
												<span className="rounded-[4px] border border-border bg-muted/50 px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
													{item.tag}
												</span>
											</div>
											<div className="space-y-1">
												<h3 className="text-sm font-bold text-foreground">
													{item.title}
												</h3>
												<p className="text-xs leading-relaxed text-muted-foreground">
													{item.description}
												</p>
											</div>
										</div>
									</article>
								);
							})}
						</div>
					</div>
				</section>

				{/* 4. Public Employee Self-Check Section */}
				<SelfCheckSection />
			</main>

			<footer className="border-t border-border bg-card py-5">
				<div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 text-xs text-muted-foreground sm:flex-row sm:px-6">
					<span className="font-mono">ADMS Presensi · {institutionName}</span>
					<span className="font-mono text-[11px]">
						absensi.kesling.biz.id · Zona Waktu WIB (Asia/Jakarta)
					</span>
				</div>
			</footer>
		</div>
	);
}
