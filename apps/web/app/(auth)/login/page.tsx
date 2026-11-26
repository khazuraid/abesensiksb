"use client";

import { type Login, LoginSchema } from "@adms/shared-types";
import { zodResolver } from "@hookform/resolvers/zod";
import {
	ArrowLeft,
	ArrowRight,
	Clock,
	Eye,
	EyeOff,
	Loader2,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";
import { useForm } from "react-hook-form";
import { fallbackRole, roleHome } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import api from "@/lib/api";

export default function LoginPage() {
	const router = useRouter();
	const [error, setError] = React.useState("");
	const [isLoading, setIsLoading] = React.useState(false);
	const [showPassword, setShowPassword] = React.useState(false);
	const [institutionName, setInstitutionName] = React.useState(
		"Puskesmas & Layanan Kesehatan",
	);

	React.useEffect(() => {
		fetch("/api/public/institution")
			.then((res) => (res.ok ? res.json() : null))
			.then((data) => {
				if (data?.name) setInstitutionName(data.name);
			})
			.catch(() => undefined);
	}, []);

	const {
		register,
		handleSubmit,
		formState: { errors },
	} = useForm<Login>({ resolver: zodResolver(LoginSchema) });

	const onSubmit = async (data: Login) => {
		setIsLoading(true);
		setError("");
		try {
			const response = await api.post("/auth/login", data);
			const user = response.data.user;
			try {
				localStorage.setItem("user", JSON.stringify(user));
			} catch {}
			const role = fallbackRole(user?.role) ?? "ADMIN";
			router.push(roleHome(role));
			router.refresh();
		} catch (exception: unknown) {
			const failure = exception as {
				response?: { data?: { message?: string } };
			};
			setError(
				failure.response?.data?.message ??
					"Alamat email atau kata sandi tidak valid.",
			);
		} finally {
			setIsLoading(false);
		}
	};

	return (
		<main className="grid min-h-dvh bg-background text-foreground lg:grid-cols-[minmax(400px,1fr)_minmax(480px,1.2fr)]">
			{/* Left Branding Panel */}
			<section className="relative hidden flex-col justify-between border-r border-border bg-primary p-12 text-primary-foreground lg:flex xl:p-16">
				<div className="flex items-center justify-between gap-4">
					<span className="text-xs font-mono font-bold uppercase tracking-widest text-primary-foreground/80">
						Sistem Operasional ADMS
					</span>
					<Link
						href="/"
						className="inline-flex items-center gap-1.5 rounded-[6px] border border-primary-foreground/25 bg-primary-foreground/10 px-2.5 py-1 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary-foreground/20"
					>
						<ArrowLeft className="h-3.5 w-3.5" />
						Cek Presensi Pegawai
					</Link>
				</div>

				<div className="space-y-6">
					<div className="inline-block rounded-[6px] border border-primary-foreground/30 bg-primary-foreground/10 px-3 py-1 text-xs font-mono font-semibold uppercase tracking-wider text-primary-foreground">
						Portal Operator &amp; Admin
					</div>
					<h1 className="text-4xl font-bold leading-tight tracking-tight xl:text-5xl">
						Pusat kendali kehadiran pegawai yang akurat, tertib, dan
						terintegrasi.
					</h1>
					<p className="text-sm leading-relaxed text-primary-foreground/85 max-w-lg">
						Otomasi pencatatan log mesin sidik jari/RFID, verifikasi jadwal
						kerja shift, pengelolaan cuti, dan laporan kehadiran instansi.
					</p>
				</div>

				<div className="text-xs font-mono text-primary-foreground/75">
					ADMS · {institutionName}
				</div>
			</section>

			{/* Right Login Form Panel */}
			<section className="flex flex-col items-center justify-center p-6 md:p-12">
				<div className="w-full max-w-md space-y-4">
					<div className="flex items-center justify-between lg:hidden">
						<span className="text-xs font-mono font-semibold text-muted-foreground truncate">
							{institutionName}
						</span>
						<Link
							href="/"
							className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline shrink-0"
						>
							<ArrowLeft className="h-3.5 w-3.5" />
							Cek Presensi
						</Link>
					</div>

					<div className="rounded-[10px] border border-border bg-card p-8 md:p-10 space-y-6">
						<div>
							<div className="flex h-10 w-10 items-center justify-center rounded-[8px] border border-primary/20 bg-primary-subtle text-primary mb-4 font-bold">
								<Clock className="h-5 w-5" />
							</div>
							<h2 className="text-2xl font-bold tracking-tight text-foreground">
								Masuk ke Sistem
							</h2>
							<p className="mt-1 text-xs text-muted-foreground">
								Masukkan kredensial akun operator, HRD, atau administrator Anda.
							</p>
						</div>

						{error && (
							<div
								role="alert"
								className="rounded-[6px] border border-[#fecaca] bg-[#fef2f2] p-3 text-xs font-medium text-[#b91c1c]"
							>
								{error}
							</div>
						)}

						<form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
							<div className="space-y-1.5">
								<label
									htmlFor="email"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Alamat Email
								</label>
								<Input
									{...register("email")}
									id="email"
									type="email"
									autoComplete="email"
									aria-invalid={Boolean(errors.email)}
									placeholder="admin@puskesmas.go.id"
								/>
								{errors.email && (
									<p className="text-xs font-medium text-destructive">
										{errors.email.message}
									</p>
								)}
							</div>

							<div className="space-y-1.5">
								<label
									htmlFor="password"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Kata Sandi
								</label>
								<div className="relative">
									<Input
										{...register("password")}
										id="password"
										type={showPassword ? "text" : "password"}
										autoComplete="current-password"
										aria-invalid={Boolean(errors.password)}
										placeholder="Masukkan kata sandi"
										className="pr-10"
									/>
									<button
										type="button"
										onClick={() => setShowPassword((prev) => !prev)}
										className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-[4px] p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
										aria-label={
											showPassword
												? "Sembunyikan kata sandi"
												: "Tampilkan kata sandi"
										}
									>
										{showPassword ? (
											<EyeOff className="h-4 w-4" />
										) : (
											<Eye className="h-4 w-4" />
										)}
									</button>
								</div>
								{errors.password && (
									<p className="text-xs font-medium text-destructive">
										{errors.password.message}
									</p>
								)}
							</div>

							<Button
								type="submit"
								variant="primary"
								disabled={isLoading}
								className="w-full h-10 text-sm font-semibold gap-2 mt-2"
							>
								{isLoading ? (
									<>
										<Loader2 className="h-4 w-4 animate-spin" />
										Memverifikasi...
									</>
								) : (
									<>
										Masuk ke Dashboard
										<ArrowRight className="h-4 w-4" />
									</>
								)}
							</Button>
						</form>

						<div className="border-t border-border pt-4 text-center">
							<Link
								href="/"
								className="text-xs text-muted-foreground hover:text-primary transition-colors"
							>
								Ingin mengecek presensi mandiri sebagai pegawai?{" "}
								<span className="font-semibold text-primary hover:underline">
									Buka Portal Cek Mandiri
								</span>
							</Link>
						</div>
					</div>
				</div>
			</section>
		</main>
	);
}
