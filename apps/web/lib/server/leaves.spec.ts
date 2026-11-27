import assert from "node:assert/strict";
import test from "node:test";
import {
	countLeaveDaysInYear,
	DEFAULT_LEAVE_QUOTAS,
	summarizeEmployeeLeaves,
} from "./services";

test("countLeaveDaysInYear counts inclusive days and clamps cross-year spans", () => {
	assert.equal(countLeaveDaysInYear("2026-05-10", "2026-05-10"), 1);
	assert.equal(countLeaveDaysInYear("2026-05-10", "2026-05-12"), 3);
	assert.equal(countLeaveDaysInYear("2026-12-30", "2027-01-02", 2026), 2);
	assert.equal(countLeaveDaysInYear("2026-12-30", "2027-01-02", 2027), 2);
	assert.equal(countLeaveDaysInYear("2025-12-01", "2025-12-05", 2026), 0);
	assert.equal(countLeaveDaysInYear("2026-05-12", "2026-05-10", 2026), 0);
});

test("summarizeEmployeeLeaves tracks remaining annual leave, sick days, and totals for APPROVED only", () => {
	const result = summarizeEmployeeLeaves(
		[
			{ id: 1, name: "Budi", employeeCode: "NIP-01", department: "Poli Umum" },
			{ id: 2, name: "Sari", employeeCode: "NIP-02", department: "Farmasi" },
		],
		[
			{
				employeeId: 1,
				type: "ANNUAL",
				startDate: "2026-02-01",
				endDate: "2026-02-05",
				status: "APPROVED",
			},
			{
				employeeId: 1,
				type: "ANNUAL",
				startDate: "2026-03-01",
				endDate: "2026-03-03",
				status: "PENDING",
			},
			{
				employeeId: 1,
				type: "SICK",
				startDate: "2026-04-10",
				endDate: "2026-04-12",
				status: "APPROVED",
			},
			{
				employeeId: 1,
				type: "PERMISSION",
				startDate: "2026-06-01",
				endDate: "2026-06-02",
				status: "APPROVED",
			},
			{
				employeeId: 2,
				type: "ANNUAL",
				startDate: "2026-01-01",
				endDate: "2026-01-15",
				status: "APPROVED",
			},
			{
				employeeId: 2,
				type: "SICK",
				startDate: "2026-07-01",
				endDate: "2026-07-02",
				status: "REJECTED",
			},
		],
		2026,
		DEFAULT_LEAVE_QUOTAS,
	);

	assert.equal(result[0]?.annualUsed, 5);
	assert.equal(result[0]?.annualLimit, 12);
	assert.equal(result[0]?.annualRemaining, 7);
	assert.equal(result[0]?.sickUsed, 3);
	assert.equal(result[0]?.sickLimit, 14);
	assert.equal(result[0]?.sickRemaining, 11);
	assert.equal(result[0]?.permissionUsed, 2);
	assert.equal(result[0]?.totalLeaveUsed, 7);
	assert.equal(result[0]?.totalAllUsed, 10);

	// Over-quota employee surfaces negative remaining clearly
	assert.equal(result[1]?.annualUsed, 15);
	assert.equal(result[1]?.annualRemaining, -3);
	assert.equal(result[1]?.sickUsed, 0);

	// Custom configured quota overrides ASN default
	const custom = summarizeEmployeeLeaves(
		[{ id: 1, name: "Budi", employeeCode: "NIP-01", department: null }],
		[
			{
				employeeId: 1,
				type: "ANNUAL",
				startDate: "2026-02-01",
				endDate: "2026-02-05",
				status: "APPROVED",
			},
		],
		2026,
		{ annual: 18, sick: 10, permission: 15, maternity: 90 },
	);
	assert.equal(custom[0]?.annualLimit, 18);
	assert.equal(custom[0]?.annualRemaining, 13);
});
