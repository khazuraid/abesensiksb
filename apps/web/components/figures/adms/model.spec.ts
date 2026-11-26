import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCycle, formatReadout } from "./model";

test("evaluateCycle progresses cleanly through scan, TCP/IP cable pulse, status lamp, and toast", () => {
	const start = evaluateCycle(0.05);
	assert.ok(start.sensorScan > 0);
	assert.equal(start.cablePulse, -1);
	assert.equal(start.statusLamp, 0);
	assert.equal(start.toastVisible, false);

	const cableMid = evaluateCycle(0.35);
	assert.ok(cableMid.cablePulse > 0 && cableMid.cablePulse < 1);
	assert.equal(cableMid.statusLamp, 0);

	const activeToast = evaluateCycle(0.75);
	assert.equal(activeToast.statusLamp, 1);
	assert.equal(activeToast.toastVisible, true);
	assert.ok(activeToast.telegramPulse > 0 && activeToast.telegramPulse < 1);

	const end = evaluateCycle(1);
	assert.equal(end.statusLamp, 0);
	assert.equal(end.toastVisible, false);
});

test("formatReadout formats telemetry string deterministically", () => {
	assert.equal(
		formatReadout(12, 142),
		"Latency 12ms · Sync: Active · Log Today: 142",
	);
});
