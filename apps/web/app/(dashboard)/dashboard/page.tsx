"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
	AlertTriangle,
	ArrowUpRight,
	BarChart3,
	CheckCircle2,
	Clock,
	LogIn,
	LogOut,
	PieChart as PieChartIcon,
	RefreshCw,
	Router,
	Users,
} from "lucide-react";
import Link from "next/link";
import * as React from "react";
import {
	Area,
	AreaChart,
	CartesianGrid,
	Cell,
	Pie,
	PieChart,
	ResponsiveContainer,
	Tooltip,
	XAxis,
	YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { StatCard } from "@/components/ui/stat-card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import api from "@/lib/api";
import { useSocket } from "@/providers/socket-provider";

interface DashboardStats {
	totalEmployees: number;
	presentToday: number;
	lateToday: number;
	devicesOnline: number;
	devicesTotal: number;
	weeklyTrend?: {
		name: string;
		present: number;
		late: number;
		absent: number;
	}[];
}

interface RecentLog {
	id: number;
	timestamp: string;
	type: "IN" | "OUT";
	status: string;
	employee?: { name: string; employeeCode: string };
	device?: { name: string; serialNumber: string };
}

interface Device {
	id: number;
	name: string;
	serialNumber: string;
	isOnline: boolean;
	lastSeen: string | null;
}

const WIB_TIMEZONE = "Asia/Jakarta";

const LOG_STATUS_BADGE: Record<
	string,
	{ label: string; variant: "success" | "warning" | "destructive" | "default" }
> = {
	PRESENT: { label: "TEPAT", variant: "success" },
	LATE: { label: "TERLAMBAT", variant: "warning" },
	EARLY_OUT: { label: "PULANG CEPAT", variant: "warning" },
	ABSENT: { label: "ALPA", variant: "destructive" },
};

export default function Dashboard() {
	const queryClient = useQueryClient();
	const { socket } = useSocket();

	const {
		data: stats,
		isLoading: statsLoading,
		isFetching: statsFetching,
		isError: statsError,
		refetch: refetchStats,
	} = useQuery<DashboardStats>({
		queryKey: ["dashboard-stats"],
		queryFn: async () => (await api.get("/attendance-logs/stats")).data,
		refetchInterval: 10000,
	});

	const {
		data: recentLogResponse,
		isLoading: feedLoading,
		isError: feedError,
	} = useQuery<{ data: RecentLog[] }>({
		queryKey: ["dashboard-feed"],
		queryFn: async () =>
			(await api.get("/attendance-logs?page=1&limit=8")).data,
		refetchInterval: 5000,
	});
	const recentLogs = recentLogResponse?.data;

	const {
		data: devicesResponse,
		isLoading: devicesLoading,
		isError: devicesError,
	} = useQuery<{ data: Device[] }>({
		queryKey: ["dashboard-devices"],
		queryFn: async () => (await api.get("/devices?page=1&limit=4")).data,
		refetchInterval: 10000,
	});
	const devices = devicesResponse?.data;

	React.useEffect(() => {
		if (!socket) return;
		const handleRefresh = () => {
			queryClient.invalidateQueries({ queryKey: ["dashboard-stats"] });
			queryClient.invalidateQueries({ queryKey: ["dashboard-feed"] });
			queryClient.invalidateQueries({ queryKey: ["dashboard-devices"] });
		};
		socket.on("attendance:new", handleRefresh);
		socket.on("device:status", handleRefresh);
		return () => {
			socket.off("attendance:new", handleRefresh);
			socket.off("device:status", handleRefresh);
		};
	}, [socket, queryClient]);

	const trendData = stats?.weeklyTrend ?? [];

	const present = stats?.presentToday ?? 0;
	const late = stats?.lateToday ?? 0;
	const absent = Math.max(0, (stats?.totalEmployees ?? 0) - present);

	const pieData = [
		{
			name: "Tepat Waktu",
			value: Math.max(0, present - late),
			color: "#15803d",
		},
		{ name: "Terlambat", value: late, color: "#b45309" },
		{ name: "Belum Hadir", value: absent, color: "#94a3b8" },
	];

	return (
		<div className="page-shell space-y-6">
			{/* Level 1: Page Header with Status & Refresh */}
			<PageHeader
				title="Ringkasan Eksekutif"
				description="Pemantauan presensi real-time dan status perangkat ADMS hari ini."
				action={
					<div className="flex items-center gap-2">
						<Button
							variant="outline"
							size="sm"
							onClick={() => refetchStats()}
							disabled={statsFetching}
							className="gap-1.5 text-xs font-mono"
						>
							<RefreshCw
								className={`h-3.5 w-3.5 ${statsFetching ? "animate-spin" : ""}`}
							/>
							Perbarui
						</Button>
						<Link href="/reports">
							<Button variant="primary" size="sm" className="gap-1.5 text-xs">
								Lihat Laporan
								<ArrowUpRight className="h-3.5 w-3.5" />
							</Button>
						</Link>
					</div>
				}
			/>

			{statsError && (
				<div
					role="alert"
					className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#fecaca] bg-[#fef2f2] px-4 py-3 text-xs text-[#b91c1c]"
				>
					<span>
						Gagal memuat ringkasan statistik hari ini. Periksa koneksi server
						lalu coba perbarui.
					</span>
					<Button
						variant="outline"
						size="sm"
						onClick={() => refetchStats()}
						className="h-7 text-xs"
					>
						Coba Lagi
					</Button>
				</div>
			)}

			{/* KPI Stat Cards (Independent Flat Cards, Zero Divide Strips) */}
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
				<StatCard
					title="Total Pegawai"
					value={statsLoading ? "—" : (stats?.totalEmployees ?? 0)}
					icon={<Users className="h-4 w-4" />}
					description="Pegawai terdaftar aktif"
				/>
				<StatCard
					title="Hadir Hari Ini"
					value={statsLoading ? "—" : (stats?.presentToday ?? 0)}
					icon={<CheckCircle2 className="h-4 w-4 text-[#15803d]" />}
					description="Check-in tercatat pada sistem"
				/>
				<StatCard
					title="Terlambat"
					value={statsLoading ? "—" : (stats?.lateToday ?? 0)}
					icon={<AlertTriangle className="h-4 w-4 text-[#b45309]" />}
					description="Melewati toleransi jam kerja"
				/>
				<StatCard
					title="Perangkat Aktif"
					value={
						statsLoading
							? "—"
							: stats
								? `${stats.devicesOnline} / ${stats.devicesTotal}`
								: "0 / 0"
					}
					icon={<Router className="h-4 w-4 text-primary" />}
					description="Mesin online dari total terdaftar"
				/>
			</div>

			{/* Charts Section: Strict Flat Aesthetics, Hairline Grids, No Gradients */}
			<div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
				{/* 7-Day Trend Chart */}
				<div className="rounded-[8px] border border-border bg-card p-5 xl:col-span-8">
					<div className="flex items-center justify-between border-b border-border/50 pb-3 mb-4">
						<div className="flex items-center gap-2">
							<BarChart3 className="h-4 w-4 text-primary" />
							<h2 className="text-sm font-bold text-foreground">
								Tren Kehadiran Mingguan
							</h2>
						</div>
						<div className="flex items-center gap-4 text-xs font-mono text-muted-foreground">
							<span className="flex items-center gap-1.5">
								<span className="h-2 w-2 rounded-full bg-[#16a34a]" /> Hadir
							</span>
							<span className="flex items-center gap-1.5">
								<span className="h-2 w-2 rounded-full bg-[#d97706]" /> Terlambat
							</span>
						</div>
					</div>

					<div className="h-[260px] w-full">
						{statsLoading ? (
							<div className="h-full w-full animate-pulse rounded-[6px] bg-muted/60" />
						) : trendData.length === 0 ? (
							<div className="flex h-full items-center justify-center text-xs text-muted-foreground">
								Belum ada data tren kehadiran 7 hari terakhir.
							</div>
						) : (
							<ResponsiveContainer width="100%" height="100%">
								<AreaChart
									data={trendData}
									margin={{ top: 10, right: 10, left: -20, bottom: 0 }}
								>
									<CartesianGrid
										strokeDasharray="0"
										vertical={false}
										stroke="#e2e8f0"
									/>
									<XAxis
										dataKey="name"
										axisLine={false}
										tickLine={false}
										tick={{
											fontSize: 11,
											fill: "#475569",
											fontFamily: "var(--font-mono)",
										}}
										dy={8}
									/>
									<YAxis
										axisLine={false}
										tickLine={false}
										tick={{
											fontSize: 11,
											fill: "#475569",
											fontFamily: "var(--font-mono)",
										}}
									/>
									<Tooltip
										contentStyle={{
											borderRadius: 8,
											border: "1px solid #e2e8f0",
											backgroundColor: "#ffffff",
											boxShadow: "var(--shadow-overlay)",
											fontSize: "12px",
											fontFamily: "var(--font-mono)",
										}}
									/>
									<Area
										type="linear"
										dataKey="present"
										name="Hadir"
										stroke="#15803d"
										strokeWidth={1.5}
										fill="#f0fdf4"
										fillOpacity={1}
									/>
									<Area
										type="linear"
										dataKey="late"
										name="Terlambat"
										stroke="#b45309"
										strokeWidth={1.5}
										fill="#fffbeb"
										fillOpacity={0.65}
									/>
								</AreaChart>
							</ResponsiveContainer>
						)}
					</div>
				</div>

				{/* Distribution Pie Chart */}
				<div className="rounded-[8px] border border-border bg-card p-5 xl:col-span-4">
					<div className="flex items-center gap-2 border-b border-border/50 pb-3 mb-4">
						<PieChartIcon className="h-4 w-4 text-primary" />
						<h2 className="text-sm font-bold text-foreground">
							Distribusi Kehadiran Hari Ini
						</h2>
					</div>

					<div className="h-[180px] w-full flex items-center justify-center">
						{statsLoading ? (
							<div className="h-32 w-32 animate-pulse rounded-full bg-muted/60" />
						) : (
							<ResponsiveContainer width="100%" height="100%">
								<PieChart>
									<Pie
										data={pieData}
										cx="50%"
										cy="50%"
										innerRadius={45}
										outerRadius={70}
										paddingAngle={2}
										dataKey="value"
										stroke="#ffffff"
										strokeWidth={2}
									>
										{pieData.map((entry) => (
											<Cell key={entry.name} fill={entry.color} />
										))}
									</Pie>
									<Tooltip
										contentStyle={{
											borderRadius: 8,
											border: "1px solid #e2e8f0",
											backgroundColor: "#ffffff",
											boxShadow: "var(--shadow-overlay)",
											fontSize: "12px",
											fontFamily: "var(--font-mono)",
										}}
									/>
								</PieChart>
							</ResponsiveContainer>
						)}
					</div>

					<div className="mt-4 space-y-2 border-t border-border/50 pt-3">
						{pieData.map((item) => (
							<div
								key={item.name}
								className="flex items-center justify-between text-xs font-mono"
							>
								<span className="flex items-center gap-2 text-muted-foreground">
									<span
										className="h-2 w-2 rounded-full"
										style={{ backgroundColor: item.color }}
									/>
									{item.name}
								</span>
								<span className="font-bold text-foreground tabular-nums">
									{item.value}
								</span>
							</div>
						))}
					</div>
				</div>
			</div>

			{/* Operational Feeds: Live Punch Logs & Devices */}
			<div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
				{/* Recent Attendance Logs Table */}
				<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-8">
					<div className="flex items-center justify-between border-b border-border/50 pb-3 mb-4">
						<div className="flex items-center gap-2">
							<Clock className="h-4 w-4 text-primary" />
							<h2 className="text-sm font-bold text-foreground">
								Feed Presensi Real-Time
							</h2>
						</div>
						<Link
							href="/logs"
							className="text-xs font-semibold text-primary hover:underline"
						>
							Lihat Semua Log →
						</Link>
					</div>

					{feedLoading ? (
						<div className="space-y-2">
							{[1, 2, 3, 4].map((k) => (
								<div
									key={k}
									className="h-11 animate-pulse rounded-[6px] bg-muted/50"
								/>
							))}
						</div>
					) : feedError ? (
						<div className="py-8 text-center text-xs text-destructive">
							Gagal memuat feed presensi terbaru.
						</div>
					) : recentLogs && recentLogs.length > 0 ? (
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Pegawai</TableHead>
									<TableHead>Waktu (WIB)</TableHead>
									<TableHead>Tipe</TableHead>
									<TableHead>Status</TableHead>
									<TableHead>Perangkat</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{recentLogs.map((log) => {
									const statusInfo = LOG_STATUS_BADGE[log.status] ?? {
										label: log.status,
										variant: "default" as const,
									};
									const isIn = log.type === "IN";
									return (
										<TableRow key={log.id}>
											<TableCell>
												<div className="flex flex-col">
													<span className="font-medium text-foreground">
														{log.employee?.name ?? "Pegawai"}
													</span>
													<span className="text-[11px] font-mono tabular-nums text-muted-foreground">
														{log.employee?.employeeCode ?? "—"}
													</span>
												</div>
											</TableCell>
											<TableCell className="font-mono tabular-nums text-xs text-muted-foreground">
												{new Date(log.timestamp).toLocaleTimeString("id-ID", {
													hour: "2-digit",
													minute: "2-digit",
													second: "2-digit",
													hour12: false,
													timeZone: WIB_TIMEZONE,
												})}
											</TableCell>
											<TableCell>
												<Badge
													variant={isIn ? "success" : "secondary"}
													className="gap-1 font-mono text-[10px]"
												>
													{isIn ? (
														<LogIn className="h-3 w-3" />
													) : (
														<LogOut className="h-3 w-3" />
													)}
													{isIn ? "MASUK" : "KELUAR"}
												</Badge>
											</TableCell>
											<TableCell>
												<Badge
													variant={statusInfo.variant}
													className="font-mono text-[10px]"
												>
													{statusInfo.label}
												</Badge>
											</TableCell>
											<TableCell className="text-xs text-muted-foreground font-mono">
												{log.device?.name ?? "Input Manual"}
											</TableCell>
										</TableRow>
									);
								})}
							</TableBody>
						</Table>
					) : (
						<div className="py-8 text-center text-xs text-muted-foreground">
							Belum ada riwayat presensi hari ini.
						</div>
					)}
				</div>

				{/* Device Health Status */}
				<div className="rounded-[8px] border border-border bg-card p-5 lg:col-span-4">
					<div className="flex items-center justify-between border-b border-border/50 pb-3 mb-4">
						<div className="flex items-center gap-2">
							<Router className="h-4 w-4 text-primary" />
							<h2 className="text-sm font-bold text-foreground">
								Status Mesin ADMS
							</h2>
						</div>
						<Link
							href="/devices"
							className="text-xs font-semibold text-primary hover:underline"
						>
							Kelola →
						</Link>
					</div>

					<div className="space-y-3">
						{devicesLoading ? (
							[1, 2, 3].map((k) => (
								<div
									key={k}
									className="h-14 animate-pulse rounded-[6px] bg-muted/50"
								/>
							))
						) : devicesError ? (
							<div className="py-6 text-center text-xs text-destructive">
								Gagal memuat status perangkat ADMS.
							</div>
						) : devices && devices.length > 0 ? (
							devices.map((device) => (
								<div
									key={device.id}
									className="flex items-center justify-between rounded-[6px] border border-border p-3 transition-colors hover:bg-muted/40"
								>
									<div className="flex flex-col">
										<span className="text-xs font-bold text-foreground">
											{device.name}
										</span>
										<span className="text-[10px] font-mono text-muted-foreground">
											SN: {device.serialNumber}
										</span>
									</div>
									<Badge
										variant={device.isOnline ? "success" : "destructive"}
										className="text-[10px] font-mono"
									>
										{device.isOnline ? "ONLINE" : "OFFLINE"}
									</Badge>
								</div>
							))
						) : (
							<div className="py-6 text-center text-xs text-muted-foreground">
								Tidak ada data perangkat.
							</div>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
