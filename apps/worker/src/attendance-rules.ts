export interface ShiftRule {
	id: number;
	name: string;
	startTime: string;
	endTime: string;
	toleranceMinutes: number;
	earlyOutTolerance: number;
	minInTime?: string | null;
	maxLateTime?: string | null;
	minOutTime?: string | null;
	maxOutTime?: string | null;
	workDays: number[];
	effectiveFrom?: string | null;
	effectiveTo?: string | null;
	isActive: boolean;
}

export interface ShiftAssignmentRule {
	employeeId: number;
	shiftId: number;
	startDate: string;
	endDate: string | null;
}

export interface AttendanceLogPoint {
	id: number;
	employeeId?: number;
	timestamp: Date;
	type?: string | null;
	status?: string | null;
}

export interface LeaveRule {
	employeeId: number;
	type: string;
	startDate: string;
	endDate: string;
	status: string;
}

export interface EvaluatedRecapDay {
	status: string;
	lateMinutes: number;
	earlyOutMinutes: number;
	isLate: boolean;
	isEarlyOut: boolean;
	presentInc: number;
	absentInc: number;
	leaveInc: number;
}

export interface MonthlyEmployeeRecap {
	days: Array<{
		date: string;
		isWorkDay: boolean;
		isHoliday: boolean;
		shiftId: number | null;
		shiftName: string | null;
		shiftStart: string | null;
		shiftEnd: string | null;
		clockIn: string | null;
		clockOut: string | null;
		status: string;
		lateMinutes: number;
		earlyOutMinutes: number;
	}>;
	shiftNames: string[];
	totalWorkDays: number;
	totalPresent: number;
	totalLate: number;
	totalEarlyOut: number;
	totalAbsent: number;
	totalLeave: number;
	totalLateMinutesSum: number;
	totalEarlyOutMinutesSum: number;
	penalty: PenaltyBreakdown;
}

export interface PenaltyBreakdown {
	totalLateMins: number;
	totalEarlyMins: number;
	totalMins: number;
	penaltyMins: number;
	missed: number;
	penaltyPunch: number;
	totalAbsent: number;
	totalLeave: number;
	total: number;
}

const jakartaDateFormatter = new Intl.DateTimeFormat("en-CA", {
	timeZone: "Asia/Jakarta",
});

const jakartaTimeFormatter = new Intl.DateTimeFormat("en-GB", {
	timeZone: "Asia/Jakarta",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});

export function parseTimeMinutes(value: string): number {
	const [h = "0", m = "0"] = value.trim().split(":");
	return Number(h) * 60 + Number(m);
}

export function formatMinutesHhmm(totalMinutes: number): string {
	const clamped = Math.max(0, Math.min(1439, Math.floor(totalMinutes)));
	const h = String(Math.floor(clamped / 60)).padStart(2, "0");
	const m = String(clamped % 60).padStart(2, "0");
	return `${h}:${m}`;
}

export function wibDateStr(value: Date = new Date()): string {
	return jakartaDateFormatter.format(value);
}

export function wibTimeStr(value: Date = new Date()): string {
	const formatted = jakartaTimeFormatter.format(value);
	// Guard against rare ICU 24:00 formatting at midnight
	return formatted.startsWith("24:") ? `00:${formatted.slice(3)}` : formatted;
}

export function scanMinutesWib(value: Date): number {
	return parseTimeMinutes(wibTimeStr(value));
}

export function weekdayFromDateStr(dateStr: string): number {
	const [y = 0, m = 1, d = 1] = dateStr.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function wibDayRange(now: Date = new Date()) {
	const dateStr = wibDateStr(now);
	const start = new Date(`${dateStr}T00:00:00+07:00`);
	return { dateStr, start, end: new Date(start.getTime() + 86_400_000 - 1) };
}

export function wibMonthRange(year: number, month: number) {
	const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
	const mm = String(month).padStart(2, "0");
	const dd = String(daysInMonth).padStart(2, "0");
	return {
		daysInMonth,
		startDate: `${year}-${mm}-01`,
		endDate: `${year}-${mm}-${dd}`,
		start: new Date(`${year}-${mm}-01T00:00:00+07:00`),
		end: new Date(`${year}-${mm}-${dd}T23:59:59.999+07:00`),
	};
}

export function getCandidateShiftsForDate<TShift extends ShiftRule>(
	employeeId: number,
	employeeShiftIds: number[],
	assignments: ShiftAssignmentRule[],
	allShifts: TShift[],
	dateStr: string,
): TShift[] {
	const weekday = weekdayFromDateStr(dateStr);
	const datedShiftIds = assignments
		.filter(
			(a) =>
				a.employeeId === employeeId &&
				a.startDate <= dateStr &&
				(!a.endDate || a.endDate >= dateStr),
		)
		.map((a) => a.shiftId);
	const applicableShiftIds = datedShiftIds.length
		? datedShiftIds
		: employeeShiftIds;
	return allShifts
		.filter(
			(s) =>
				applicableShiftIds.includes(s.id) &&
				s.isActive &&
				s.workDays.includes(weekday) &&
				(!s.effectiveFrom || dateStr >= s.effectiveFrom) &&
				(!s.effectiveTo || dateStr <= s.effectiveTo),
		)
		.sort(
			(a, b) =>
				(b.effectiveFrom ?? "").localeCompare(a.effectiveFrom ?? "") ||
				a.id - b.id,
		);
}

export function resolveShiftDayLogs<T extends AttendanceLogPoint>(
	dayLogs: T[],
	shift: Pick<
		ShiftRule,
		| "startTime"
		| "endTime"
		| "minInTime"
		| "maxLateTime"
		| "minOutTime"
		| "maxOutTime"
	> | null,
): { inLog: T | undefined; outLog: T | undefined } {
	if (!shift || !dayLogs.length) {
		return { inLog: undefined, outLog: undefined };
	}
	const sortedLogs = [...dayLogs].sort(
		(a, b) => a.timestamp.getTime() - b.timestamp.getTime(),
	);
	const startMinutes = parseTimeMinutes(shift.startTime);
	const endMinutes = parseTimeMinutes(shift.endTime);
	const midpoint = Math.floor((startMinutes + endMinutes) / 2);
	const inStart = shift.minInTime ? parseTimeMinutes(shift.minInTime) : 0;
	const inEnd = shift.maxLateTime
		? parseTimeMinutes(shift.maxLateTime)
		: midpoint;
	const outStart = shift.minOutTime
		? parseTimeMinutes(shift.minOutTime)
		: midpoint;
	const outEnd = shift.maxOutTime ? parseTimeMinutes(shift.maxOutTime) : 1439;

	const inCandidates = sortedLogs.filter((log) => {
		const scan = scanMinutesWib(log.timestamp);
		return scan >= inStart && scan <= inEnd;
	});
	const outCandidates = sortedLogs.filter((log) => {
		const scan = scanMinutesWib(log.timestamp);
		return scan >= outStart && scan <= outEnd;
	});

	let inLog = inCandidates[0];
	let outLog = outCandidates[outCandidates.length - 1];

	if (inLog && outLog && inLog.id === outLog.id) {
		const scanTime = scanMinutesWib(inLog.timestamp);
		if (scanTime < midpoint) {
			outLog = undefined;
		} else if (scanTime > midpoint) {
			inLog = undefined;
		} else if (inLog.type === "OUT") {
			inLog = undefined;
		} else {
			outLog = undefined;
		}
	}

	return { inLog, outLog };
}

export function selectBestShiftForDay<
	TLog extends AttendanceLogPoint,
	TShift extends Pick<
		ShiftRule,
		| "startTime"
		| "endTime"
		| "minInTime"
		| "maxLateTime"
		| "minOutTime"
		| "maxOutTime"
	>,
>(dayLogs: TLog[], candidateShifts: TShift[]) {
	let shift: TShift | null = candidateShifts[0] ?? null;
	let { inLog, outLog } = resolveShiftDayLogs(dayLogs, shift);
	if (candidateShifts.length <= 1 || !dayLogs.length) {
		return { shift, inLog, outLog };
	}
	const distance = (
		matched: { inLog: TLog | undefined; outLog: TLog | undefined },
		candidate: TShift,
	) => {
		let total = 0;
		if (matched.inLog) {
			total += Math.abs(
				scanMinutesWib(matched.inLog.timestamp) -
					parseTimeMinutes(candidate.startTime),
			);
		}
		if (matched.outLog) {
			total += Math.abs(
				scanMinutesWib(matched.outLog.timestamp) -
					parseTimeMinutes(candidate.endTime),
			);
		}
		return total;
	};
	let bestScore = (inLog ? 1 : 0) + (outLog ? 1 : 0);
	let bestDistance = shift ? distance({ inLog, outLog }, shift) : Infinity;
	for (const candidate of candidateShifts.slice(1)) {
		const matched = resolveShiftDayLogs(dayLogs, candidate);
		const score = (matched.inLog ? 1 : 0) + (matched.outLog ? 1 : 0);
		const dist = distance(matched, candidate);
		if (
			score > bestScore ||
			(score === bestScore && score > 0 && dist < bestDistance)
		) {
			shift = candidate;
			inLog = matched.inLog;
			outLog = matched.outLog;
			bestScore = score;
			bestDistance = dist;
		}
	}
	return { shift, inLog, outLog };
}

export function evaluateRecapDay(input: {
	dateStr: string;
	todayStr: string;
	isWorkDay: boolean;
	hasApprovedLeave: boolean;
	inLog?: { timestamp: Date };
	outLog?: { timestamp: Date };
	shift: Pick<
		ShiftRule,
		"startTime" | "endTime" | "toleranceMinutes" | "earlyOutTolerance"
	> | null;
}): EvaluatedRecapDay {
	const { inLog, outLog, shift } = input;
	let status = "-";
	let lateMinutes = 0;
	let earlyOutMinutes = 0;
	let isLate = false;
	let isEarlyOut = false;
	let presentInc = 0;
	let absentInc = 0;
	let leaveInc = 0;

	if (!input.isWorkDay) {
		status = "-";
	} else if (inLog || outLog) {
		if (inLog && shift) {
			const scan = scanMinutesWib(inLog.timestamp);
			const cutoff = parseTimeMinutes(shift.startTime) + shift.toleranceMinutes;
			if (scan > cutoff) {
				isLate = true;
				lateMinutes = scan - cutoff;
			}
		}
		if (outLog && shift) {
			const scan = scanMinutesWib(outLog.timestamp);
			const limit = parseTimeMinutes(shift.endTime) - shift.earlyOutTolerance;
			if (scan < limit) {
				isEarlyOut = true;
				earlyOutMinutes = limit - scan;
			}
		}
		if (isLate) status = "LATE";
		else if (isEarlyOut) status = "EARLY_OUT";
		else status = "PRESENT";
		presentInc = 1;
	} else if (input.dateStr <= input.todayStr && input.hasApprovedLeave) {
		status = "LEAVE";
		leaveInc = 1;
	} else if (input.dateStr < input.todayStr) {
		status = "ABSENT";
		absentInc = 1;
	} else {
		status = input.dateStr === input.todayStr ? "IN_PROGRESS" : "-";
	}

	return {
		status,
		lateMinutes,
		earlyOutMinutes,
		isLate,
		isEarlyOut,
		presentInc,
		absentInc,
		leaveInc,
	};
}

export function computePenalty(
	emp: {
		totalLateMinutesSum?: number;
		totalEarlyOutMinutesSum?: number;
		totalAbsent: number;
		totalLeave: number;
		days: Array<{
			date?: string;
			isWorkDay: boolean;
			isHoliday: boolean;
			status: string;
			clockIn: string | null;
			clockOut: string | null;
			lateMinutes?: number;
			earlyOutMinutes?: number;
		}>;
	},
	todayDate: string = wibDateStr(),
): PenaltyBreakdown {
	const totalLateMins =
		emp.totalLateMinutesSum ??
		emp.days.reduce((sum, d) => sum + (d.lateMinutes || 0), 0);
	const totalEarlyMins =
		emp.totalEarlyOutMinutesSum ??
		emp.days.reduce((sum, d) => sum + (d.earlyOutMinutes || 0), 0);
	const totalMins = totalLateMins + totalEarlyMins;
	const penaltyMins = Math.floor(totalMins / 420);
	let missed = 0;
	for (const d of emp.days) {
		const isFinalizedDay = !d.date || !todayDate || d.date < todayDate;
		if (
			isFinalizedDay &&
			d.isWorkDay &&
			!d.isHoliday &&
			d.status !== "LEAVE" &&
			Boolean(d.clockIn) !== Boolean(d.clockOut)
		) {
			missed++;
		}
	}
	const penaltyPunch = Math.floor(missed / 2);
	const total = penaltyMins + penaltyPunch + emp.totalAbsent + emp.totalLeave;
	return {
		totalLateMins,
		totalEarlyMins,
		totalMins,
		penaltyMins,
		missed,
		penaltyPunch,
		totalAbsent: emp.totalAbsent,
		totalLeave: emp.totalLeave,
		total,
	};
}

export function buildEmployeeMonthlyRecap(input: {
	employeeId: number;
	employeeShiftIds: number[];
	assignments: ShiftAssignmentRule[];
	allShifts: ShiftRule[];
	logs: AttendanceLogPoint[];
	holidays: Set<string>;
	approvedLeaves: LeaveRule[];
	year: number;
	month: number;
	todayStr?: string;
}): MonthlyEmployeeRecap {
	const todayStr = input.todayStr ?? wibDateStr();
	const { daysInMonth } = wibMonthRange(input.year, input.month);
	const mm = String(input.month).padStart(2, "0");

	let totalWorkDays = 0;
	let totalPresent = 0;
	let totalLate = 0;
	let totalEarlyOut = 0;
	let totalAbsent = 0;
	let totalLeave = 0;
	let totalLateMinutesSum = 0;
	let totalEarlyOutMinutesSum = 0;
	const days: MonthlyEmployeeRecap["days"] = [];

	for (let day = 1; day <= daysInMonth; day++) {
		const dateStr = `${input.year}-${mm}-${String(day).padStart(2, "0")}`;
		const candidateShifts = getCandidateShiftsForDate(
			input.employeeId,
			input.employeeShiftIds,
			input.assignments,
			input.allShifts,
			dateStr,
		);
		const dayLogs = input.logs
			.filter((l) => wibDateStr(l.timestamp) === dateStr)
			.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
		const { shift, inLog, outLog } = selectBestShiftForDay(
			dayLogs,
			candidateShifts,
		);
		const isHoliday = input.holidays.has(dateStr);
		const isWorkDay = Boolean(shift) && !isHoliday;
		if (isWorkDay) totalWorkDays++;
		const hasApprovedLeave = input.approvedLeaves.some(
			(l) => dateStr >= l.startDate && dateStr <= l.endDate,
		);
		const evaluated = evaluateRecapDay({
			dateStr,
			todayStr,
			isWorkDay,
			hasApprovedLeave,
			inLog,
			outLog,
			shift,
		});
		totalPresent += evaluated.presentInc;
		if (evaluated.isLate) totalLate++;
		if (evaluated.isEarlyOut) totalEarlyOut++;
		totalAbsent += evaluated.absentInc;
		totalLeave += evaluated.leaveInc;
		totalLateMinutesSum += evaluated.lateMinutes;
		totalEarlyOutMinutesSum += evaluated.earlyOutMinutes;

		days.push({
			date: dateStr,
			isWorkDay,
			isHoliday,
			shiftId: shift?.id ?? null,
			shiftName: shift?.name ?? null,
			shiftStart: shift?.startTime ?? null,
			shiftEnd: shift?.endTime ?? null,
			clockIn: inLog ? wibTimeStr(inLog.timestamp) : null,
			clockOut: outLog ? wibTimeStr(outLog.timestamp) : null,
			status: evaluated.status,
			lateMinutes: evaluated.lateMinutes,
			earlyOutMinutes: evaluated.earlyOutMinutes,
		});
	}

	const shiftNames = Array.from(
		new Set(
			days.map((d) => d.shiftName).filter((n): n is string => Boolean(n)),
		),
	);
	const penalty = computePenalty(
		{
			totalLateMinutesSum,
			totalEarlyOutMinutesSum,
			totalAbsent,
			totalLeave,
			days,
		},
		todayStr,
	);

	return {
		days,
		shiftNames,
		totalWorkDays,
		totalPresent,
		totalLate,
		totalEarlyOut,
		totalAbsent,
		totalLeave,
		totalLateMinutesSum,
		totalEarlyOutMinutesSum,
		penalty,
	};
}

export interface DailyReportSummary {
	dateStr: string;
	holidayName: string | null;
	totalActive: number;
	scheduled: number;
	offSchedule: number;
	present: number;
	onTime: number;
	late: number;
	earlyOut: number;
	missingClockOut: number;
	leave: number;
	absent: number;
}

export function buildDailyReportSummary(input: {
	dateStr: string;
	holidayName: string | null;
	employees: Array<{ id: number; shiftIds: number[] }>;
	assignments: ShiftAssignmentRule[];
	allShifts: ShiftRule[];
	todayLogs: AttendanceLogPoint[];
	approvedLeaves: LeaveRule[];
}): DailyReportSummary {
	const isHoliday = Boolean(input.holidayName);
	let scheduled = 0;
	let offSchedule = 0;
	let present = 0;
	let onTime = 0;
	let late = 0;
	let earlyOut = 0;
	let missingClockOut = 0;
	let leave = 0;
	let absent = 0;

	const logsByEmployee = new Map<number, AttendanceLogPoint[]>();
	for (const log of input.todayLogs) {
		if (log.employeeId === undefined) continue;
		const list = logsByEmployee.get(log.employeeId) ?? [];
		list.push(log);
		logsByEmployee.set(log.employeeId, list);
	}

	const leaveIds = new Set(
		input.approvedLeaves
			.filter(
				(l) =>
					l.status === "APPROVED" &&
					input.dateStr >= l.startDate &&
					input.dateStr <= l.endDate,
			)
			.map((l) => l.employeeId),
	);

	for (const emp of input.employees) {
		const candidateShifts = getCandidateShiftsForDate(
			emp.id,
			emp.shiftIds,
			input.assignments,
			input.allShifts,
			input.dateStr,
		);
		const empLogs = logsByEmployee.get(emp.id) ?? [];
		const { shift, inLog, outLog } = selectBestShiftForDay(
			empLogs,
			candidateShifts,
		);
		const isWorkDay = Boolean(shift) && !isHoliday;
		if (!isWorkDay) {
			offSchedule++;
			continue;
		}
		scheduled++;
		const evaluated = evaluateRecapDay({
			dateStr: input.dateStr,
			todayStr: input.dateStr,
			isWorkDay,
			hasApprovedLeave: leaveIds.has(emp.id),
			inLog,
			outLog,
			shift,
		});
		if (evaluated.presentInc > 0) {
			present++;
			if (evaluated.isLate) late++;
			if (evaluated.isEarlyOut) earlyOut++;
			if (!evaluated.isLate && !evaluated.isEarlyOut) onTime++;
			if (inLog && !outLog) missingClockOut++;
		} else if (evaluated.leaveInc > 0) {
			leave++;
		} else {
			absent++;
		}
	}

	return {
		dateStr: input.dateStr,
		holidayName: input.holidayName,
		totalActive: input.employees.length,
		scheduled,
		offSchedule,
		present,
		onTime,
		late,
		earlyOut,
		missingClockOut,
		leave,
		absent,
	};
}

/**
 * Determine the trigger time (in minutes from 00:00 WIB) and cutoff end time
 * for a shift's missing clock-in reminder.
 *
 * - Morning shifts starting at or before `globalReminderTime` respect `globalReminderTime`,
 *   never firing before `startTime + toleranceMinutes`.
 * - Later shifts (e.g. Shift Siang 14:00, Shift Malam 21:00) fire right after their own
 *   `startTime + toleranceMinutes` instead of firing prematurely in the morning.
 * - Reminders never fire after the shift has ended (`endTime`).
 */
export function computeShiftClockInReminderWindow(
	shift: Pick<
		ShiftRule,
		"startTime" | "endTime" | "toleranceMinutes" | "maxLateTime"
	>,
	globalReminderTime: string,
): { triggerMinutes: number; cutoffMinutes: number } {
	const start = parseTimeMinutes(shift.startTime);
	const end = parseTimeMinutes(shift.endTime);
	const deadline = start + Math.max(0, shift.toleranceMinutes);
	const globalTrigger = parseTimeMinutes(globalReminderTime);
	const triggerMinutes =
		start <= globalTrigger ? Math.max(globalTrigger, deadline) : deadline;
	const cutoffMinutes = end > triggerMinutes ? end : 1439;
	return { triggerMinutes, cutoffMinutes };
}

/**
 * Determine the trigger time and cutoff time for a shift's missing clock-out reminder.
 *
 * - If `globalClockOutReminderTime` falls within `[endTime, maxOutTime)`, use it.
 * - Otherwise, fire 15 minutes after `endTime` (clamped inside `maxOutTime` if configured)
 *   so Shift Pagi (ending 14:00, maxOut 16:00) gets reminded before 16:00, and Shift Siang
 *   (ending 21:00) does NOT get falsely reminded at 16:30.
 */
export function computeShiftClockOutReminderWindow(
	shift: Pick<ShiftRule, "endTime" | "maxOutTime">,
	globalClockOutReminderTime: string,
): { triggerMinutes: number; cutoffMinutes: number } {
	const end = parseTimeMinutes(shift.endTime);
	const globalTrigger = parseTimeMinutes(globalClockOutReminderTime);
	const maxOut = shift.maxOutTime ? parseTimeMinutes(shift.maxOutTime) : 1439;
	const cutoffMinutes = Math.max(end, maxOut);
	let triggerMinutes: number;
	if (globalTrigger >= end && globalTrigger < cutoffMinutes) {
		triggerMinutes = globalTrigger;
	} else {
		const natural = end + 15;
		const latestUseful = Math.max(end, cutoffMinutes - 15);
		triggerMinutes = Math.min(natural, latestUseful);
	}
	return { triggerMinutes, cutoffMinutes };
}

export interface EvaluatedScanAlert {
	effectiveType: "IN" | "OUT";
	statusCode:
		| "PRESENT"
		| "LATE"
		| "EARLY_OUT"
		| "OUT_OF_WINDOW"
		| "HOLIDAY"
		| "NO_SHIFT";
	statusLabel: string;
	shiftName: string | null;
	shiftWindow: string | null;
	lateMinutes: number;
	earlyOutMinutes: number;
}

/**
 * Evaluate a single incoming biometric scan against the employee's shift schedule
 * and day's logs using the exact same rules as ReportsService / Rekap Harian.
 */
export function evaluateScanForAlert(input: {
	scanTimestamp: Date;
	rawType: "IN" | "OUT";
	rawStatus: string;
	dayLogs: AttendanceLogPoint[];
	candidateShifts: ShiftRule[];
	holidayName: string | null;
}): EvaluatedScanAlert {
	const scanMin = scanMinutesWib(input.scanTimestamp);
	const scanMs = input.scanTimestamp.getTime();
	const combinedLogs: AttendanceLogPoint[] = input.dayLogs.some(
		(l) => l.timestamp.getTime() === scanMs,
	)
		? input.dayLogs
		: [
				...input.dayLogs,
				{ id: -1, timestamp: input.scanTimestamp, type: input.rawType },
			];

	if (input.holidayName) {
		return {
			effectiveType: input.rawType,
			statusCode: "HOLIDAY",
			statusLabel: `Hari Libur (${input.holidayName})`,
			shiftName: null,
			shiftWindow: null,
			lateMinutes: 0,
			earlyOutMinutes: 0,
		};
	}

	if (!input.candidateShifts.length) {
		return {
			effectiveType: input.rawType,
			statusCode: "NO_SHIFT",
			statusLabel: "Di Luar Jadwal Shift",
			shiftName: null,
			shiftWindow: null,
			lateMinutes: 0,
			earlyOutMinutes: 0,
		};
	}

	const { shift, inLog, outLog } = selectBestShiftForDay(
		combinedLogs,
		input.candidateShifts,
	);
	if (!shift) {
		return {
			effectiveType: input.rawType,
			statusCode: "NO_SHIFT",
			statusLabel: "Di Luar Jadwal Shift",
			shiftName: null,
			shiftWindow: null,
			lateMinutes: 0,
			earlyOutMinutes: 0,
		};
	}

	const shiftWindow = `${shift.startTime.slice(0, 5)}–${shift.endTime.slice(0, 5)} WIB`;
	const startMin = parseTimeMinutes(shift.startTime);
	const endMin = parseTimeMinutes(shift.endTime);
	const midpoint = Math.floor((startMin + endMin) / 2);
	const inStart = shift.minInTime ? parseTimeMinutes(shift.minInTime) : 0;
	const inEnd = shift.maxLateTime
		? parseTimeMinutes(shift.maxLateTime)
		: midpoint;
	const outStart = shift.minOutTime
		? parseTimeMinutes(shift.minOutTime)
		: midpoint;
	const outEnd = shift.maxOutTime ? parseTimeMinutes(shift.maxOutTime) : 1439;

	const inWindow = scanMin >= inStart && scanMin <= inEnd;
	const outWindow = scanMin >= outStart && scanMin <= outEnd;

	// Determine effective IN/OUT matching resolveShiftDayLogs
	let effectiveType: "IN" | "OUT" | null = null;
	if (outLog && outLog.timestamp.getTime() === scanMs) {
		effectiveType = "OUT";
	} else if (inLog && inLog.timestamp.getTime() === scanMs) {
		effectiveType = "IN";
	} else if (inWindow && !outWindow) {
		effectiveType = "IN";
	} else if (outWindow && !inWindow) {
		effectiveType = "OUT";
	} else if (inWindow && outWindow) {
		effectiveType =
			scanMin < midpoint ? "IN" : scanMin > midpoint ? "OUT" : input.rawType;
	}

	if (!effectiveType) {
		return {
			effectiveType: input.rawType,
			statusCode: "OUT_OF_WINDOW",
			statusLabel: "⚠️ Di Luar Rentang Jam Shift",
			shiftName: shift.name,
			shiftWindow,
			lateMinutes: 0,
			earlyOutMinutes: 0,
		};
	}

	if (effectiveType === "IN") {
		const cutoff = startMin + shift.toleranceMinutes;
		if (scanMin > cutoff) {
			const lateMinutes = scanMin - cutoff;
			return {
				effectiveType: "IN",
				statusCode: "LATE",
				statusLabel: `⚠️ Terlambat (${lateMinutes} menit)`,
				shiftName: shift.name,
				shiftWindow,
				lateMinutes,
				earlyOutMinutes: 0,
			};
		}
		return {
			effectiveType: "IN",
			statusCode: "PRESENT",
			statusLabel: "Tepat Waktu",
			shiftName: shift.name,
			shiftWindow,
			lateMinutes: 0,
			earlyOutMinutes: 0,
		};
	}

	const earlyLimit = endMin - shift.earlyOutTolerance;
	if (scanMin < earlyLimit) {
		const earlyOutMinutes = earlyLimit - scanMin;
		return {
			effectiveType: "OUT",
			statusCode: "EARLY_OUT",
			statusLabel: `⚠️ Pulang Cepat (${earlyOutMinutes} menit)`,
			shiftName: shift.name,
			shiftWindow,
			lateMinutes: 0,
			earlyOutMinutes,
		};
	}

	return {
		effectiveType: "OUT",
		statusCode: "PRESENT",
		statusLabel: "Tepat Waktu",
		shiftName: shift.name,
		shiftWindow,
		lateMinutes: 0,
		earlyOutMinutes: 0,
	};
}

const DAY_NAMES_ID = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"] as const;

export function formatWorkDaysId(workDays: number[]): string {
	const unique = Array.from(new Set(workDays))
		.filter((d) => d >= 0 && d <= 6)
		.sort((a, b) => a - b);
	if (!unique.length) return "-";
	return unique.map((d) => DAY_NAMES_ID[d]).join(", ");
}

export function formatIndonesianStatus(
	status: string,
	lateMinutes = 0,
	earlyOutMinutes = 0,
): string {
	switch (status) {
		case "PRESENT":
			return "Tepat Waktu";
		case "LATE":
			return earlyOutMinutes > 0
				? `Terlambat (${lateMinutes} mnt) & Pulang Cepat (${earlyOutMinutes} mnt)`
				: lateMinutes > 0
					? `Terlambat (${lateMinutes} mnt)`
					: "Terlambat";
		case "EARLY_OUT":
			return earlyOutMinutes > 0
				? `Pulang Cepat (${earlyOutMinutes} mnt)`
				: "Pulang Cepat";
		case "LEAVE":
			return "Cuti / Izin";
		case "ABSENT":
			return "Tidak Hadir (Alpa)";
		case "IN_PROGRESS":
			return "Belum Absen";
		default:
			return "Libur / Off";
	}
}
