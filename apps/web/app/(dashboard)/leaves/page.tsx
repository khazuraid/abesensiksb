"use client";

import type { Employee } from "@adms/shared-types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	CalendarOff,
	Check,
	Clock,
	HeartPulse,
	Plus,
	RotateCcw,
	Search,
	Settings2,
	Trash2,
	UserCheck,
	X as XIcon,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";
import PaginationControls from "@/components/pagination-controls";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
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

interface Leave {
	id: number;
	employeeId?: number;
	type: string;
	startDate: string;
	endDate: string;
	days?: number;
	reason: string | null;
	status: "PENDING" | "APPROVED" | "REJECTED";
	createdAt: string;
	employee: { name: string; employeeCode: string } | null;
}

interface LeaveQuotas {
	annual: number;
	sick: number;
	permission: number;
	maternity: number;
}

interface EmployeeLeaveSummary {
	employeeId: number;
	name: string;
	employeeCode: string;
	department: string;
	annualUsed: number;
	annualLimit: number;
	annualRemaining: number;
	sickUsed: number;
	sickLimit: number;
	sickRemaining: number;
	permissionUsed: number;
	permissionLimit: number;
	maternityUsed: number;
	maternityLimit: number;
	otherUsed: number;
	totalLeaveUsed: number;
	totalAllUsed: number;
}

const ASN_DEFAULT_QUOTAS: LeaveQuotas = {
	annual: 12,
	sick: 14,
	permission: 30,
	maternity: 90,
};

const typeLabels: Record<string, string> = {
	ANNUAL: "Cuti Tahunan",
	SICK: "Sakit",
	PERMISSION: "Izin",
	MATERNITY: "Cuti Melahirkan",
	OTHER: "Lainnya",
};

export default function LeavesPage() {
	const queryClient = useQueryClient();
	const currentYear = new Date().getFullYear();
	const [year, setYear] = React.useState(currentYear);
	const [summarySearch, setSummarySearch] = React.useState("");
	const [showForm, setShowForm] = React.useState(false);
	const [showQuotaModal, setShowQuotaModal] = React.useState(false);
	const [rejectTarget, setRejectTarget] = React.useState<Leave | null>(null);
	const [rejectionReason, setRejectionReason] = React.useState("");
	const [quotaForm, setQuotaForm] =
		React.useState<LeaveQuotas>(ASN_DEFAULT_QUOTAS);
	const [form, setForm] = React.useState({
		employeeId: "",
		type: "ANNUAL",
		startDate: "",
		endDate: "",
		reason: "",
	});

	const [page, setPage] = React.useState(1);

	const { data: me } = useQuery<{ role?: string }>({
		queryKey: ["auth-me"],
		queryFn: async () => (await api.get("/auth/me")).data,
	});
	const isManager = me?.role === "ADMIN" || me?.role === "HRD";

	const { data: response, isLoading } = useQuery({
		queryKey: ["leaves", page],
		queryFn: async () => (await api.get(`/leaves?page=${page}&limit=10`)).data,
	});

	const { data: summaryResponse, isLoading: isLoadingSummary } = useQuery<{
		year: number;
		quotas: LeaveQuotas;
		summary: EmployeeLeaveSummary[];
	}>({
		queryKey: ["leaves-summary", year, summarySearch],
		queryFn: async () =>
			(
				await api.get(
					`/leaves/summary?year=${year}&search=${encodeURIComponent(summarySearch)}`,
				)
			).data,
	});

	const leaves: Leave[] = response?.data || [];
	const meta = response?.meta;
	const quotas = summaryResponse?.quotas ?? ASN_DEFAULT_QUOTAS;
	const summaryList = summaryResponse?.summary ?? [];

	const { data: employeeResponse } = useQuery<{ data: Employee[] }>({
		queryKey: ["employees-list"],
		queryFn: async () => (await api.get("/employees?page=1&limit=100")).data,
		enabled: isManager,
	});
	const employees = employeeResponse?.data || [];

	const saveQuotaMutation = useMutation({
		mutationFn: async (data: LeaveQuotas) => {
			return (await api.patch("/leaves/quotas", data)).data;
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["leaves-summary"] });
			setShowQuotaModal(false);
			toast.success("Batas cuti tahunan berhasil diperbarui");
		},
		onError: (err: any) => {
			toast.error(err.response?.data?.message || "Gagal menyimpan batas cuti");
		},
	});

	const createMutation = useMutation({
		mutationFn: async (data: typeof form) => {
			await api.post("/leaves", {
				type: data.type,
				startDate: data.startDate,
				endDate: data.endDate,
				reason: data.reason || undefined,
				...(data.employeeId ? { employeeId: Number(data.employeeId) } : {}),
			});
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["leaves"] });
			queryClient.invalidateQueries({ queryKey: ["leaves-summary"] });
			setShowForm(false);
			setForm({
				employeeId: "",
				type: "ANNUAL",
				startDate: "",
				endDate: "",
				reason: "",
			});
			toast.success("Pengajuan cuti berhasil dibuat");
		},
		onError: (err: any) => {
			toast.error(
				err.response?.data?.message || "Gagal membuat pengajuan cuti",
			);
		},
	});

	const approveMutation = useMutation({
		mutationFn: async (id: number) => {
			await api.patch(`/leaves/${id}/approve`);
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["leaves"] });
			queryClient.invalidateQueries({ queryKey: ["leaves-summary"] });
			queryClient.invalidateQueries({ queryKey: ["dashboard-stats"] });
			toast.success("Pengajuan cuti disetujui");
		},
		onError: (err: any) => {
			toast.error(
				err.response?.data?.message || "Gagal menyetujui pengajuan cuti",
			);
		},
	});

	const rejectMutation = useMutation({
		mutationFn: async ({ id, reason }: { id: number; reason: string }) => {
			await api.patch(`/leaves/${id}/reject`, { rejectionReason: reason });
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["leaves"] });
			queryClient.invalidateQueries({ queryKey: ["leaves-summary"] });
			queryClient.invalidateQueries({ queryKey: ["dashboard-stats"] });
			setRejectTarget(null);
			setRejectionReason("");
			toast.info("Pengajuan cuti ditolak");
		},
		onError: (err: any) => {
			toast.error(
				err.response?.data?.message || "Gagal menolak pengajuan cuti",
			);
		},
	});

	const deleteMutation = useMutation({
		mutationFn: async (id: number) => {
			await api.delete(`/leaves/${id}`);
		},
		onSuccess: () => {
			queryClient.invalidateQueries({ queryKey: ["leaves"] });
			queryClient.invalidateQueries({ queryKey: ["leaves-summary"] });
			toast.success("Data cuti dihapus");
		},
		onError: (err: any) => {
			toast.error(
				err.response?.data?.message || "Gagal menghapus pengajuan cuti",
			);
		},
	});

	const pendingCount = leaves.filter((l) => l.status === "PENDING").length;
	const totalLeaveDaysSum = React.useMemo(
		() => summaryList.reduce((acc, s) => acc + s.totalLeaveUsed, 0),
		[summaryList],
	);
	const totalSickDaysSum = React.useMemo(
		() => summaryList.reduce((acc, s) => acc + s.sickUsed, 0),
		[summaryList],
	);
	const selectedEmployeeSummary = React.useMemo(
		() =>
			summaryList.find((s) => String(s.employeeId) === form.employeeId) ?? null,
		[summaryList, form.employeeId],
	);

	return (
		<div className="page-shell space-y-6">
			{/* Level 1: Page Header */}
			<PageHeader
				title="Manajemen Cuti & Izin"
				description="Pantau sisa cuti, total cuti & sakit per pegawai, serta verifikasi permohonan ketidakhadiran."
				action={
					<div className="flex flex-wrap items-center gap-2">
						<select
							aria-label="Pilih tahun cuti"
							value={year}
							onChange={(e) => setYear(Number(e.target.value))}
							className="h-8 rounded-[6px] border border-border bg-card px-2.5 text-xs font-mono text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
						>
							{[currentYear - 1, currentYear, currentYear + 1].map((y) => (
								<option key={y} value={y}>
									Tahun {y}
								</option>
							))}
						</select>
						{isManager && (
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									setQuotaForm(quotas);
									setShowQuotaModal(true);
								}}
								className="gap-1.5"
							>
								<Settings2 className="h-4 w-4" />
								Atur Batas Cuti
							</Button>
						)}
						<Button
							variant="primary"
							size="sm"
							onClick={() => {
								const selfRow = summaryList[0];
								if (!isManager && selfRow) {
									setForm((prev) => ({
										...prev,
										employeeId: String(selfRow.employeeId),
									}));
								}
								setShowForm(true);
							}}
							className="gap-1.5"
						>
							<Plus className="h-4 w-4" />
							Ajukan Cuti
						</Button>
					</div>
				}
			/>

			{/* KPI Stat Cards */}
			<div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
				<StatCard
					title="Total Pengajuan"
					value={meta?.total ?? leaves.length}
					icon={<CalendarOff className="h-4 w-4" />}
					description="Riwayat permohonan tercatat"
				/>
				<StatCard
					title="Menunggu Persetujuan"
					value={pendingCount}
					icon={<Clock className="h-4 w-4 text-amber-600" />}
					description="Perlu tindakan verifikasi"
				/>
				<StatCard
					title={`Total Cuti (${year})`}
					value={`${totalLeaveDaysSum} Hari`}
					icon={<UserCheck className="h-4 w-4 text-emerald-600" />}
					description={`Batas cuti tahunan: ${quotas.annual} hr/pegawai`}
				/>
				<StatCard
					title={`Total Sakit (${year})`}
					value={`${totalSickDaysSum} Hari`}
					icon={<HeartPulse className="h-4 w-4 text-rose-600" />}
					description={`Batas sakit (surat dokter): ${quotas.sick} hr/pegawai`}
				/>
			</div>

			{/* Rekap Sisa Cuti & Sakit Pegawai */}
			<div className="overflow-hidden rounded-[8px] border border-border bg-card [&>div]:rounded-none [&>div]:border-0">
				<div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
					<div>
						<h2 className="text-sm font-semibold text-foreground">
							Rekap Sisa Cuti &amp; Sakit Pegawai ({year})
						</h2>
						<p className="text-[11px] text-muted-foreground">
							Acuan ASN/PNS (PP 11/2017 jo. PP 17/2020 &amp; PerBKN 24/2017):
							Tahunan {quotas.annual} hr · Sakit {quotas.sick} hr · Izin/Alasan
							Penting {quotas.permission} hr · Melahirkan {quotas.maternity} hr
						</p>
					</div>
					{isManager && (
						<div className="relative w-full sm:w-60">
							<Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
							<Input
								placeholder="Cari pegawai atau NIP..."
								value={summarySearch}
								onChange={(e) => setSummarySearch(e.target.value)}
								className="pl-8 text-xs h-8"
							/>
						</div>
					)}
				</div>
				<div className="max-h-72 overflow-y-auto">
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>NIP</TableHead>
								<TableHead>Nama Pegawai</TableHead>
								<TableHead className="text-center">Cuti Tahunan</TableHead>
								<TableHead className="text-center">Sisa Cuti</TableHead>
								<TableHead className="text-center">Sakit</TableHead>
								<TableHead className="text-center">Izin / Lainnya</TableHead>
								<TableHead className="text-center">
									Total Cuti &amp; Sakit
								</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{isLoadingSummary ? (
								[1, 2, 3].map((k) => (
									<TableRow key={k} className="animate-pulse">
										<TableCell colSpan={7} className="h-10 bg-card" />
									</TableRow>
								))
							) : summaryList.length === 0 ? (
								<TableRow>
									<TableCell
										colSpan={7}
										className="py-8 text-center text-xs text-muted-foreground"
									>
										Tidak ada data pegawai ditemukan.
									</TableCell>
								</TableRow>
							) : (
								summaryList.map((row) => {
									const otherDays =
										row.permissionUsed + row.maternityUsed + row.otherUsed;
									return (
										<TableRow key={row.employeeId}>
											<TableCell className="font-mono text-xs text-muted-foreground">
												{row.employeeCode}
											</TableCell>
											<TableCell className="font-semibold text-foreground">
												{row.name}
											</TableCell>
											<TableCell className="text-center font-mono text-xs">
												<span className="font-bold text-foreground">
													{row.annualUsed}
												</span>
												<span className="text-muted-foreground">
													{" "}
													/ {row.annualLimit} hr
												</span>
											</TableCell>
											<TableCell className="text-center">
												<Badge
													variant={
														row.annualRemaining <= 0
															? "destructive"
															: row.annualRemaining <= 3
																? "warning"
																: "success"
													}
													className="font-mono text-[11px]"
												>
													{row.annualRemaining} hr
												</Badge>
											</TableCell>
											<TableCell className="text-center font-mono text-xs">
												<span
													className={
														row.sickRemaining <= 0
															? "font-bold text-rose-700"
															: "font-bold text-amber-700"
													}
												>
													{row.sickUsed}
												</span>
												<span className="text-muted-foreground">
													{" "}
													/ {row.sickLimit} hr
												</span>
											</TableCell>
											<TableCell className="text-center font-mono text-xs text-muted-foreground">
												{otherDays} hr
											</TableCell>
											<TableCell className="text-center font-mono text-xs font-bold text-foreground">
												{row.totalAllUsed} hr
											</TableCell>
										</TableRow>
									);
								})
							)}
						</TableBody>
					</Table>
				</div>
			</div>

			{/* Table Container */}
			<div className="overflow-hidden rounded-[8px] border border-border bg-card [&>div]:rounded-none [&>div]:border-0">
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>NIP</TableHead>
							<TableHead>Nama Pegawai</TableHead>
							<TableHead>Jenis Cuti</TableHead>
							<TableHead>Mulai</TableHead>
							<TableHead>Selesai</TableHead>
							<TableHead className="text-center">Durasi</TableHead>
							<TableHead>Keterangan</TableHead>
							<TableHead>Status</TableHead>
							<TableHead className="text-right">Aksi</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{isLoading ? (
							[1, 2, 3].map((k) => (
								<TableRow key={k} className="animate-pulse">
									<TableCell colSpan={9} className="h-12 bg-card" />
								</TableRow>
							))
						) : leaves.length === 0 ? (
							<TableRow>
								<TableCell
									colSpan={9}
									className="py-10 text-center text-xs text-muted-foreground"
								>
									Tidak ada permohonan cuti.
								</TableCell>
							</TableRow>
						) : (
							leaves.map((leave) => (
								<TableRow key={leave.id}>
									<TableCell className="font-mono text-xs text-muted-foreground">
										{leave.employee?.employeeCode ?? "—"}
									</TableCell>
									<TableCell className="font-bold text-foreground">
										{leave.employee?.name ?? "Tidak Diketahui"}
									</TableCell>
									<TableCell className="text-xs">
										{typeLabels[leave.type] || leave.type}
									</TableCell>
									<TableCell className="font-mono text-xs text-muted-foreground">
										{leave.startDate}
									</TableCell>
									<TableCell className="font-mono text-xs text-muted-foreground">
										{leave.endDate}
									</TableCell>
									<TableCell className="text-center font-mono text-xs font-semibold text-foreground">
										{leave.days ?? "—"} hr
									</TableCell>
									<TableCell className="text-xs text-muted-foreground max-w-xs truncate">
										{leave.reason || "—"}
									</TableCell>
									<TableCell>
										<Badge
											variant={
												leave.status === "APPROVED"
													? "success"
													: leave.status === "PENDING"
														? "warning"
														: "destructive"
											}
											className="text-[10px]"
										>
											{leave.status === "APPROVED"
												? "DISETUJUI"
												: leave.status === "PENDING"
													? "MENUNGGU"
													: "DITOLAK"}
										</Badge>
									</TableCell>
									<TableCell className="text-right">
										{isManager ? (
											<div className="flex items-center justify-end gap-1">
												{leave.status === "PENDING" && (
													<>
														<Button
															variant="ghost"
															size="icon"
															className="h-8 w-8 text-emerald-600 hover:bg-emerald-50"
															onClick={() => approveMutation.mutate(leave.id)}
															title="Setujui"
														>
															<Check className="h-4 w-4" />
														</Button>
														<Button
															variant="ghost"
															size="icon"
															className="h-8 w-8 text-amber-600 hover:bg-amber-50"
															onClick={() => {
																setRejectTarget(leave);
																setRejectionReason("");
															}}
															title="Tolak"
														>
															<XIcon className="h-4 w-4" />
														</Button>
													</>
												)}
												<Button
													variant="ghost"
													size="icon"
													className="h-8 w-8 text-muted-foreground hover:text-destructive"
													onClick={() => {
														if (confirm("Hapus permohonan cuti ini?")) {
															deleteMutation.mutate(leave.id);
														}
													}}
													title="Hapus"
												>
													<Trash2 className="h-3.5 w-3.5" />
												</Button>
											</div>
										) : (
											<span className="text-xs text-muted-foreground">—</span>
										)}
									</TableCell>
								</TableRow>
							))
						)}
					</TableBody>
				</Table>

				<PaginationControls
					meta={meta}
					onPageChange={setPage}
					disabled={isLoading}
				/>
			</div>

			{/* Form Modal (Data Dasar Pattern) */}
			{showForm && (
				<Modal
					open={showForm}
					onOpenChange={setShowForm}
					title="Form Pengajuan Cuti Pegawai"
					description="Pilih pegawai dan tentukan rentang tanggal izin/cuti yang dimohonkan."
					maxWidth="2xl"
					footer={
						<div className="flex items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								onClick={() => setShowForm(false)}
								disabled={createMutation.isPending}
							>
								Batal
							</Button>
							<Button
								variant="primary"
								size="sm"
								onClick={() => createMutation.mutate(form)}
								disabled={
									createMutation.isPending ||
									(isManager && !form.employeeId) ||
									!form.startDate ||
									!form.endDate
								}
							>
								{createMutation.isPending ? "Menyimpan..." : "Ajukan"}
							</Button>
						</div>
					}
				>
					<div className="space-y-4">
						<div className="space-y-1.5">
							<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
								Pilih Pegawai *
							</label>
							<select
								value={form.employeeId}
								onChange={(e) =>
									setForm({ ...form, employeeId: e.target.value })
								}
								disabled={!isManager}
								className="flex h-9 w-full rounded-[6px] border border-border bg-card px-3 text-xs text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20 disabled:opacity-70"
							>
								<option value="">Pilih pegawai...</option>
								{(isManager
									? employees
									: summaryList.map((s) => ({
											id: s.employeeId,
											name: s.name,
											employeeCode: s.employeeCode,
										}))
								).map((emp) => (
									<option key={emp.id} value={emp.id}>
										{emp.name} ({emp.employeeCode})
									</option>
								))}
							</select>
							{selectedEmployeeSummary && (
								<div className="rounded-[6px] border border-border bg-muted/30 px-3 py-2 text-[11px] font-mono flex flex-wrap items-center justify-between gap-2">
									<span>
										Sisa Cuti Tahunan {year}:{" "}
										<strong
											className={
												selectedEmployeeSummary.annualRemaining <= 0
													? "text-destructive"
													: "text-emerald-700"
											}
										>
											{selectedEmployeeSummary.annualRemaining} /{" "}
											{selectedEmployeeSummary.annualLimit} hr
										</strong>
									</span>
									<span>
										Sakit terpakai:{" "}
										<strong>
											{selectedEmployeeSummary.sickUsed} /{" "}
											{selectedEmployeeSummary.sickLimit} hr
										</strong>
									</span>
								</div>
							)}
						</div>

						<div className="space-y-1.5">
							<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
								Jenis Cuti *
							</label>
							<select
								value={form.type}
								onChange={(e) => setForm({ ...form, type: e.target.value })}
								className="flex h-9 w-full rounded-[6px] border border-border bg-card px-3 text-xs text-foreground focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
							>
								{Object.entries(typeLabels).map(([key, label]) => (
									<option key={key} value={key}>
										{label}
									</option>
								))}
							</select>
						</div>

						<div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
							<div className="space-y-1.5">
								<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
									Tanggal Mulai *
								</label>
								<Input
									type="date"
									value={form.startDate}
									onChange={(e) =>
										setForm({ ...form, startDate: e.target.value })
									}
									className="text-xs font-mono"
								/>
							</div>

							<div className="space-y-1.5">
								<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
									Tanggal Selesai *
								</label>
								<Input
									type="date"
									value={form.endDate}
									onChange={(e) =>
										setForm({ ...form, endDate: e.target.value })
									}
									className="text-xs font-mono"
								/>
							</div>
						</div>

						<div className="space-y-1.5">
							<label className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono">
								Alasan / Keterangan
							</label>
							<Input
								value={form.reason}
								onChange={(e) => setForm({ ...form, reason: e.target.value })}
								placeholder="Contoh: Keperluan keluarga mendesak"
							/>
						</div>
					</div>
				</Modal>
			)}

			{/* Modal Penolakan Cuti */}
			{rejectTarget && (
				<Modal
					open={Boolean(rejectTarget)}
					onOpenChange={(open) => {
						if (!open) {
							setRejectTarget(null);
							setRejectionReason("");
						}
					}}
					title="Tolak Pengajuan Cuti"
					description={`Berikan alasan penolakan untuk ${rejectTarget.employee?.name ?? "pegawai ini"} (${rejectTarget.startDate} s/d ${rejectTarget.endDate}).`}
					footer={
						<div className="flex items-center gap-2">
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									setRejectTarget(null);
									setRejectionReason("");
								}}
								disabled={rejectMutation.isPending}
							>
								Batal
							</Button>
							<Button
								variant="destructive"
								size="sm"
								onClick={() => {
									if (!rejectionReason.trim()) {
										toast.error("Alasan penolakan wajib diisi");
										return;
									}
									rejectMutation.mutate({
										id: rejectTarget.id,
										reason: rejectionReason.trim(),
									});
								}}
								disabled={rejectMutation.isPending || !rejectionReason.trim()}
							>
								{rejectMutation.isPending ? "Memproses..." : "Tolak Cuti"}
							</Button>
						</div>
					}
				>
					<div className="space-y-2">
						<label
							htmlFor="leave-rejection-reason"
							className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
						>
							Alasan Penolakan *
						</label>
						<Input
							id="leave-rejection-reason"
							value={rejectionReason}
							onChange={(e) => setRejectionReason(e.target.value)}
							placeholder="Contoh: Jadwal pelayanan sedang padat pada tanggal tersebut"
						/>
					</div>
				</Modal>
			)}

			{/* Modal Pengaturan Batas Cuti */}
			{showQuotaModal && isManager && (
				<Modal
					open={showQuotaModal}
					onOpenChange={setShowQuotaModal}
					title="Atur Batas Cuti (Hari/Tahun)"
					description="Default mengikuti aturan cuti ASN/PNS (PP 11/2017 jo. PP 17/2020 & PerBKN 24/2017). Dapat disesuaikan dengan kebijakan instansi."
					footer={
						<div className="flex w-full items-center justify-between gap-2">
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setQuotaForm(ASN_DEFAULT_QUOTAS)}
								className="gap-1.5 text-xs"
							>
								<RotateCcw className="h-3.5 w-3.5" />
								Reset Default ASN
							</Button>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									size="sm"
									onClick={() => setShowQuotaModal(false)}
									disabled={saveQuotaMutation.isPending}
								>
									Batal
								</Button>
								<Button
									variant="primary"
									size="sm"
									onClick={() => saveQuotaMutation.mutate(quotaForm)}
									disabled={saveQuotaMutation.isPending}
								>
									{saveQuotaMutation.isPending
										? "Menyimpan..."
										: "Simpan Batas"}
								</Button>
							</div>
						</div>
					}
				>
					<div className="space-y-4">
						<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
							<div className="space-y-1.5">
								<label
									htmlFor="quota-annual"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Cuti Tahunan (hari)
								</label>
								<Input
									id="quota-annual"
									type="number"
									min={0}
									max={366}
									value={quotaForm.annual}
									onChange={(e) =>
										setQuotaForm({
											...quotaForm,
											annual: Math.max(
												0,
												Math.min(366, Number(e.target.value) || 0),
											),
										})
									}
									className="font-mono text-xs"
								/>
								<p className="text-[11px] text-muted-foreground">
									Standar ASN: 12 hari kerja/tahun
								</p>
							</div>
							<div className="space-y-1.5">
								<label
									htmlFor="quota-sick"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Cuti Sakit (hari)
								</label>
								<Input
									id="quota-sick"
									type="number"
									min={0}
									max={366}
									value={quotaForm.sick}
									onChange={(e) =>
										setQuotaForm({
											...quotaForm,
											sick: Math.max(
												0,
												Math.min(366, Number(e.target.value) || 0),
											),
										})
									}
									className="font-mono text-xs"
								/>
								<p className="text-[11px] text-muted-foreground">
									Ambang surat dokter ASN: 14 hari (&gt;14 hari perlu dokter
									pemerintah)
								</p>
							</div>
							<div className="space-y-1.5">
								<label
									htmlFor="quota-permission"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Izin / Alasan Penting (hari)
								</label>
								<Input
									id="quota-permission"
									type="number"
									min={0}
									max={366}
									value={quotaForm.permission}
									onChange={(e) =>
										setQuotaForm({
											...quotaForm,
											permission: Math.max(
												0,
												Math.min(366, Number(e.target.value) || 0),
											),
										})
									}
									className="font-mono text-xs"
								/>
								<p className="text-[11px] text-muted-foreground">
									Standar ASN: maksimal 1 bulan (30 hari)
								</p>
							</div>
							<div className="space-y-1.5">
								<label
									htmlFor="quota-maternity"
									className="text-xs font-semibold uppercase tracking-wider text-muted-foreground font-mono"
								>
									Cuti Melahirkan (hari)
								</label>
								<Input
									id="quota-maternity"
									type="number"
									min={0}
									max={366}
									value={quotaForm.maternity}
									onChange={(e) =>
										setQuotaForm({
											...quotaForm,
											maternity: Math.max(
												0,
												Math.min(366, Number(e.target.value) || 0),
											),
										})
									}
									className="font-mono text-xs"
								/>
								<p className="text-[11px] text-muted-foreground">
									Standar ASN: 3 bulan (90 hari)
								</p>
							</div>
						</div>
					</div>
				</Modal>
			)}
		</div>
	);
}
