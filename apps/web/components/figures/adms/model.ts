export interface ScanLogEvent {
	employeeName: string;
	unit: string;
	timeWib: string;
	latencyMs: number;
	status: "Hadir Tepat Waktu";
	channel: string;
}

export const INITIAL_TELEMETRY = {
	latencyMs: 12,
	syncStatus: "Active",
	logToday: 142,
} as const;

export const SAMPLE_SCAN_LOGS: readonly ScanLogEvent[] = [
	{
		employeeName: "dr. Rina Kusuma",
		unit: "Poli Umum",
		timeWib: "07:28 WIB",
		latencyMs: 12,
		status: "Hadir Tepat Waktu",
		channel: "Telegram Grup TU",
	},
	{
		employeeName: "Ns. Hendra Wijaya",
		unit: "IGD & Tindakan",
		timeWib: "07:29 WIB",
		latencyMs: 11,
		status: "Hadir Tepat Waktu",
		channel: "Telegram Grup TU",
	},
	{
		employeeName: "Apt. Sari Dewi",
		unit: "Farmasi",
		timeWib: "07:30 WIB",
		latencyMs: 13,
		status: "Hadir Tepat Waktu",
		channel: "Telegram Grup TU",
	},
	{
		employeeName: "Budi Santoso, SKM",
		unit: "Kesling",
		timeWib: "07:30 WIB",
		latencyMs: 12,
		status: "Hadir Tepat Waktu",
		channel: "Telegram Grup TU",
	},
] as const;

export const CYCLE_DURATION_MS = 2900;
export const IDLE_DEMO_INTERVAL_MS = 6500;

export interface CyclePhases {
	sensorScan: number;
	laserSweep: number;
	cablePulse: number;
	serverBusy: number;
	dbPulse: number;
	telegramPulse: number;
	statusLamp: number;
	toastVisible: boolean;
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const windowEnv = (t: number, start: number, end: number) => {
	if (t <= start || t >= end) return 0;
	const u = (t - start) / (end - start);
	return Math.sin(u * Math.PI);
};

export function evaluateCycle(progress: number): CyclePhases {
	const t = clamp01(progress);
	const sensorScan = windowEnv(t, 0.0, 0.26);
	const laserSweep = clamp01(t / 0.24);
	const cablePulse = t >= 0.16 && t <= 0.54 ? (t - 0.16) / 0.38 : -1;
	const serverBusy = windowEnv(t, 0.44, 0.82);
	const dbPulse = t >= 0.48 && t <= 0.72 ? (t - 0.48) / 0.24 : -1;
	const telegramPulse = t >= 0.56 && t <= 0.84 ? (t - 0.56) / 0.28 : -1;
	const statusLamp =
		t < 0.52 ? 0 : t < 0.62 ? (t - 0.52) / 0.1 : t < 0.92 ? 1 : (1 - t) / 0.08;
	const toastVisible = t >= 0.62 && t <= 0.98;
	return {
		sensorScan,
		laserSweep,
		cablePulse,
		serverBusy,
		dbPulse,
		telegramPulse,
		statusLamp: clamp01(statusLamp),
		toastVisible,
	};
}

export function formatReadout(latencyMs: number, logToday: number) {
	return `Latency ${latencyMs}ms · Sync: Active · Log Today: ${logToday}`;
}
