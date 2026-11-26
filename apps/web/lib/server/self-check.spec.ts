import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { buildPublicSelfCheckPayload, matchesEmployeeCode } from "./services";

test("matchesEmployeeCode compares trimmed codes case-insensitively and rejects blanks", () => {
	assert.equal(matchesEmployeeCode("NIP-19880101", "nip-19880101"), true);
	assert.equal(matchesEmployeeCode("12345 ", " 12345"), true);
	assert.equal(matchesEmployeeCode("12345", "12346"), false);
	assert.equal(matchesEmployeeCode("12345", ""), false);
	assert.equal(matchesEmployeeCode("", ""), false);
});

test("buildPublicSelfCheckPayload strictly excludes Jaspel, photoUrl, and employeeCode", () => {
	const payload = buildPublicSelfCheckPayload({
		institutionName: "UPTD Puskesmas Sejahtera",
		employee: {
			id: 7,
			name: "Budi Santoso",
			department: "Poli Umum",
			position: "Perawat",
		},
		todayDate: "2026-11-26",
		todayEntry: {
			date: "2026-11-26",
			isWorkDay: true,
			isHoliday: false,
			shiftName: "Shift Pagi",
			shiftStart: "07:30",
			shiftEnd: "14:30",
			clockIn: "07:25",
			clockOut: null,
			status: "PRESENT",
			lateMinutes: 0,
			earlyOutMinutes: 0,
		},
		shifts: [
			{
				id: 1,
				name: "Shift Pagi",
				startTime: "07:30",
				endTime: "14:30",
				isOvernight: false,
				isFlexible: false,
				daysOfWeek: [1, 2, 3, 4, 5, 6],
			},
		],
		month: 11,
		year: 2026,
		monthlyRecap: {
			totalPresent: 18,
			totalLate: 1,
			totalAbsent: 0,
			totalLeave: 1,
			days: [
				{
					date: "2026-11-26",
					isWorkDay: true,
					isHoliday: false,
					shiftName: "Shift Pagi",
					clockIn: "07:25",
					clockOut: null,
					status: "PRESENT",
					lateMinutes: 0,
					earlyOutMinutes: 0,
				},
			],
		},
	});

	const serialized = JSON.stringify(payload);
	assert.doesNotMatch(
		serialized,
		/photoUrl|employeeCode|jaspel|nominal|salary/i,
	);
	assert.equal(payload.institutionName, "UPTD Puskesmas Sejahtera");
	assert.equal(payload.today.clockIn, "07:25");
	assert.equal(payload.monthlyRecap.totalPresent, 18);
});

test("public self-check routes are exposed in proxy and rate-limited in API", () => {
	const proxy = readFileSync(resolve(process.cwd(), "proxy.ts"), "utf8");
	const apiRoute = readFileSync(
		resolve(process.cwd(), "app/api/[[...path]]/route.ts"),
		"utf8",
	);
	assert.match(proxy, /pathname === "\/"/);
	assert.match(proxy, /pathname\.startsWith\("\/api\/public\/"\)/);
	assert.match(apiRoute, /selfCheckRateLimiter\.check/);
	assert.match(apiRoute, /path\[1\] === "self-check"/);
});
