import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { resolveShiftDayLogs } from "./services";

const services = readFileSync(
	resolve(process.cwd(), "lib/server/services.ts"),
	"utf8",
);

const regularShift = {
	startTime: "07:00",
	endTime: "14:00",
	minInTime: "05:00",
	maxLateTime: "10:00",
	minOutTime: "10:01",
	maxOutTime: "16:00",
};

const wib = (time: string) => new Date(`2026-04-06T${time}:00+07:00`);

test("rekap harian memasukkan semua log dalam rentang shift tanpa terhalang type IN/OUT mesin", () => {
	const result = resolveShiftDayLogs(
		[
			{ id: 1, timestamp: wib("07:05"), type: "IN" },
			{ id: 2, timestamp: wib("14:05"), type: "IN" },
		],
		regularShift,
	);
	assert.equal(result.inLog?.id, 1);
	assert.equal(result.outLog?.id, 2);

	const swapped = resolveShiftDayLogs(
		[
			{ id: 3, timestamp: wib("06:55"), type: "OUT" },
			{ id: 4, timestamp: wib("14:15"), type: "IN" },
		],
		regularShift,
	);
	assert.equal(swapped.inLog?.id, 3);
	assert.equal(swapped.outLog?.id, 4);
});

test("rekap harian menolak log di luar batas jam masuk/pulang shift dan menyertakan batas tepat", () => {
	const outOfRange = resolveShiftDayLogs(
		[
			{ id: 1, timestamp: wib("04:59"), type: "IN" },
			{ id: 2, timestamp: wib("16:01"), type: "OUT" },
		],
		regularShift,
	);
	assert.equal(outOfRange.inLog, undefined);
	assert.equal(outOfRange.outLog, undefined);

	const mixed = resolveShiftDayLogs(
		[
			{ id: 10, timestamp: wib("04:30"), type: "IN" },
			{ id: 11, timestamp: wib("05:00"), type: "IN" },
			{ id: 12, timestamp: wib("10:00"), type: "IN" },
			{ id: 13, timestamp: wib("10:01"), type: "IN" },
			{ id: 14, timestamp: wib("16:00"), type: "OUT" },
			{ id: 15, timestamp: wib("17:30"), type: "OUT" },
		],
		regularShift,
	);
	assert.equal(mixed.inLog?.id, 11);
	assert.equal(mixed.outLog?.id, 14);
});

test("rekap harian menolak semua log bila hari tidak memiliki shift aktif", () => {
	const result = resolveShiftDayLogs(
		[
			{ id: 1, timestamp: wib("07:00"), type: "IN" },
			{ id: 2, timestamp: wib("14:00"), type: "OUT" },
		],
		null,
	);
	assert.equal(result.inLog, undefined);
	assert.equal(result.outLog, undefined);
});

test("rekap harian mengelompokkan log memakai tanggal Asia/Jakarta, bukan waktu lokal server", () => {
	assert.match(services, /timezoneDate\(log\.timestamp\) === dateStr/);
	assert.doesNotMatch(services, /log\.timestamp\.getFullYear\(\) === year/);
	assert.doesNotMatch(services, /log\.timestamp\.getMonth\(\) === month - 1/);
});

test("rekap harian mendukung single scan sesuai rentang shift dan tidak menggandakan scan pada overlap", () => {
	const inOnly = resolveShiftDayLogs(
		[{ id: 1, timestamp: wib("07:12"), type: "IN" }],
		regularShift,
	);
	assert.equal(inOnly.inLog?.id, 1);
	assert.equal(inOnly.outLog, undefined);

	const outOnly = resolveShiftDayLogs(
		[{ id: 2, timestamp: wib("14:05"), type: "IN" }],
		regularShift,
	);
	assert.equal(outOnly.inLog, undefined);
	assert.equal(outOnly.outLog?.id, 2);

	const midpointOverlap = resolveShiftDayLogs(
		[{ id: 3, timestamp: wib("10:30"), type: "IN" }],
		{ startTime: "07:00", endTime: "14:00" },
	);
	assert.equal(midpointOverlap.inLog?.id, 3);
	assert.equal(midpointOverlap.outLog, undefined);
});

test("rekap harian mengakui scan tunggal sebagai hadir dan jam absen tercatat sesuai scan", () => {
	assert.match(services, /else if \(inLog \|\| outLog\)/);
	assert.match(
		services,
		/clockIn: inLog \? formatTime\(inLog\.timestamp\) : null/,
	);
	assert.match(
		services,
		/clockOut: outLog \? formatTime\(outLog\.timestamp\) : null/,
	);
});

test("rekap harian memvalidasi rentang tanggal masa berlaku shift dan penempatan tanggal pegawai", () => {
	assert.match(
		services,
		/\(!s\.effectiveFrom \|\| dateStr >= s\.effectiveFrom\)/,
	);
	assert.match(services, /\(!s\.effectiveTo \|\| dateStr <= s\.effectiveTo\)/);
	assert.match(services, /assignment\.startDate <= dateStr/);
	assert.match(
		services,
		/\(!assignment\.endDate \|\| assignment\.endDate >= dateStr\)/,
	);
	assert.match(
		services,
		/const applicableShiftIds = datedShiftIds\.length\s*\?\s*datedShiftIds\s*:\s*employee\.shiftIds;/,
	);
});

test("evaluasi keterlambatan dan pulang cepat dicatat secara terpisah ke akumulasi tanpa saling menimpa", () => {
	assert.match(services, /if \(isLate\) totalLate\+\+;/);
	assert.match(services, /if \(isEarlyOut\) totalEarlyOut\+\+;/);
	assert.match(services, /totalLateMinutesSum \+= lateMinutes;/);
	assert.match(services, /totalEarlyOutMinutesSum \+= earlyOutMinutes;/);
});

test("tidak ada kalkulasi shift malam / overnight lintas hari pada rekap harian", () => {
	// Pastikan nextDayLogs dan overnight dihapus dari buildDailyRecap
	assert.doesNotMatch(services, /const nextDayLogs = logs/);
	assert.doesNotMatch(services, /const overnight = shift/);
	assert.doesNotMatch(services, /scan \+ 1440/);
});

test("alokasi sisa pembulatan Jaspel (Largest Remainder) hanya diberikan ke pegawai berpoin > 0", () => {
	assert.match(services, /filter\(\(r\) => r\.jumlahTotalPoin > 0\)/);
	assert.match(services, /item\.row\.finalAmount \+= 1/);
});

test("perubahan shift pegawai dan rentang shift tersinkron penuh dengan rekap harian (WIB)", () => {
	assert.match(services, /private async replaceShiftAssignments\(/);
	assert.match(
		services,
		/if \(data\.shiftIds !== undefined\) \{\s*await this\.replaceShiftAssignments\(tx, \[id\], data\.shiftIds\);/,
	);
	assert.match(services, /startDate: shift\?\.effectiveFrom \?\? "1970-01-01"/);
	assert.match(services, /startDate: result\.effectiveFrom \?\? "1970-01-01"/);
	assert.match(services, /T00:00:00\+07:00/);
	assert.match(services, /const weekday = weekdayFromDateStr\(dateStr\)/);
	assert.match(services, /shiftName: shift\?\.name \?\? null/);
});
