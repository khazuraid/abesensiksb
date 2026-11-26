"use client";

import { CheckCircle2, Fingerprint, Radio, Send } from "lucide-react";
import * as React from "react";
import { useInView, useStillness } from "@/components/iso/react/live";
import {
	CABLES_ART,
	LAMP_ART,
	SERVER_ART,
	TELEGRAM_ART,
	TERMINAL_ART,
} from "./geometry";
import {
	CYCLE_DURATION_MS,
	evaluateCycle,
	IDLE_DEMO_INTERVAL_MS,
	INITIAL_TELEMETRY,
	SAMPLE_SCAN_LOGS,
	type ScanLogEvent,
} from "./model";
import { HEIGHT, WIDTH } from "./view";

interface AdmsLiveProps {
	base: React.ReactNode;
	cables: React.ReactNode;
	db: React.ReactNode;
	server: React.ReactNode;
	telegram: React.ReactNode;
	lamp: React.ReactNode;
	terminal: React.ReactNode;
}

const SENSOR_POLYGON = TERMINAL_ART.sensorHitPoints
	.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`)
	.join(" ");

function setCablePulse(
	pathEl: SVGPathElement | null,
	dotEl: SVGCircleElement | null,
	progress: number,
) {
	if (!pathEl || !dotEl) return;
	if (progress < 0 || progress > 1) {
		pathEl.style.opacity = "0";
		dotEl.style.opacity = "0";
		return;
	}
	const total = pathEl.getTotalLength();
	const segLen = Math.max(18, total * 0.28);
	const head = progress * total;
	pathEl.style.opacity = "0.95";
	pathEl.style.strokeDasharray = `${segLen} ${total + segLen}`;
	pathEl.style.strokeDashoffset = `${segLen - head}`;
	const pt = pathEl.getPointAtLength(Math.min(total, Math.max(0, head)));
	dotEl.setAttribute("cx", pt.x.toFixed(1));
	dotEl.setAttribute("cy", pt.y.toFixed(1));
	dotEl.style.opacity = "1";
}

export function AdmsLive({
	base,
	cables,
	db,
	server,
	telegram,
	lamp,
	terminal,
}: AdmsLiveProps) {
	const stageRef = React.useRef<HTMLDivElement>(null);
	const inView = useInView(stageRef);
	const reducedMotion = useStillness();

	// Live SVG refs mutated directly in rAF (0 React re-renders per frame)
	const laserRef = React.useRef<SVGLineElement>(null);
	const sensorGlowRef = React.useRef<SVGPathElement>(null);
	const tcpPathRef = React.useRef<SVGPathElement>(null);
	const tcpDotRef = React.useRef<SVGCircleElement>(null);
	const dbPathRef = React.useRef<SVGPathElement>(null);
	const dbDotRef = React.useRef<SVGCircleElement>(null);
	const tgPathRef = React.useRef<SVGPathElement>(null);
	const tgDotRef = React.useRef<SVGCircleElement>(null);
	const lampPathRef = React.useRef<SVGPathElement>(null);
	const lampDotRef = React.useRef<SVGCircleElement>(null);
	const lampHaloRef = React.useRef<SVGCircleElement>(null);
	const lampCoreRef = React.useRef<SVGCircleElement>(null);
	const serverLedRefs = React.useRef<Array<SVGCircleElement | null>>([]);
	const tgRing1Ref = React.useRef<SVGPathElement>(null);
	const tgRing2Ref = React.useRef<SVGPathElement>(null);
	const tgLedRef = React.useRef<SVGCircleElement>(null);

	const cycleStartRef = React.useRef<number | null>(null);
	const logIndexRef = React.useRef<number>(0);
	const loggedThisCycleRef = React.useRef<boolean>(false);

	const [logCount, setLogCount] = React.useState<number>(
		INITIAL_TELEMETRY.logToday,
	);
	const [activeEvent, setActiveEvent] = React.useState<ScanLogEvent>(
		SAMPLE_SCAN_LOGS[0]!,
	);
	const [toastOpen, setToastOpen] = React.useState<boolean>(false);
	const [lampActive, setLampActive] = React.useState<boolean>(false);

	const triggerScan = React.useCallback(
		(increment = true) => {
			const nextEvent =
				SAMPLE_SCAN_LOGS[logIndexRef.current % SAMPLE_SCAN_LOGS.length]!;
			logIndexRef.current += 1;
			setActiveEvent(nextEvent);

			if (reducedMotion) {
				if (increment) setLogCount((c) => c + 1);
				setLampActive(true);
				setToastOpen(true);
				return;
			}

			loggedThisCycleRef.current = !increment;
			cycleStartRef.current = performance.now();
		},
		[reducedMotion],
	);

	// Calm idle demo loop while visible in viewport
	React.useEffect(() => {
		if (!inView || reducedMotion) return;
		const initial = window.setTimeout(() => {
			if (cycleStartRef.current === null) triggerScan(false);
		}, 900);
		const timer = window.setInterval(() => {
			if (cycleStartRef.current === null) triggerScan(false);
		}, IDLE_DEMO_INTERVAL_MS);
		return () => {
			window.clearTimeout(initial);
			window.clearInterval(timer);
		};
	}, [inView, reducedMotion, triggerScan]);

	// Main rAF loop driving cable pulses, optical laser sweep, server LEDs & lamp glow
	React.useEffect(() => {
		if (!inView || reducedMotion) return;
		let raf = 0;

		const tick = (now: number) => {
			const start = cycleStartRef.current;
			if (start !== null) {
				const elapsed = now - start;
				const progress = elapsed / CYCLE_DURATION_MS;

				if (progress >= 1) {
					cycleStartRef.current = null;
					setToastOpen(false);
					setLampActive(false);
					if (laserRef.current) laserRef.current.style.opacity = "0";
					if (sensorGlowRef.current) sensorGlowRef.current.style.opacity = "0";
					setCablePulse(tcpPathRef.current, tcpDotRef.current, -1);
					setCablePulse(dbPathRef.current, dbDotRef.current, -1);
					setCablePulse(tgPathRef.current, tgDotRef.current, -1);
					setCablePulse(lampPathRef.current, lampDotRef.current, -1);
					if (lampHaloRef.current) lampHaloRef.current.style.opacity = "0";
					if (lampCoreRef.current) lampCoreRef.current.style.opacity = "0.22";
					if (tgRing1Ref.current) tgRing1Ref.current.style.opacity = "0";
					if (tgRing2Ref.current) tgRing2Ref.current.style.opacity = "0";
					if (tgLedRef.current) tgLedRef.current.style.opacity = "0.25";
					for (const led of serverLedRefs.current) {
						if (led) led.style.opacity = "0.25";
					}
				} else {
					const p = evaluateCycle(progress);

					// 1. Optical fingerprint sensor scan beam
					if (laserRef.current) {
						const [s0, s1] = TERMINAL_ART.scanStart;
						const [e0, e1] = TERMINAL_ART.scanEnd;
						const u = p.laserSweep;
						laserRef.current.setAttribute(
							"x1",
							(s0[0] + (e0[0] - s0[0]) * u).toFixed(1),
						);
						laserRef.current.setAttribute(
							"y1",
							(s0[1] + (e0[1] - s0[1]) * u).toFixed(1),
						);
						laserRef.current.setAttribute(
							"x2",
							(s1[0] + (e1[0] - s1[0]) * u).toFixed(1),
						);
						laserRef.current.setAttribute(
							"y2",
							(s1[1] + (e1[1] - s1[1]) * u).toFixed(1),
						);
						laserRef.current.style.opacity = (p.sensorScan * 0.95).toFixed(2);
					}
					if (sensorGlowRef.current) {
						sensorGlowRef.current.style.opacity = (p.sensorScan * 0.28).toFixed(
							2,
						);
					}

					// 2. Pulses along Ethernet TCP/IP, DB Bus, Status Lamp Lead & Telegram Relay
					setCablePulse(tcpPathRef.current, tcpDotRef.current, p.cablePulse);
					setCablePulse(dbPathRef.current, dbDotRef.current, p.dbPulse);
					setCablePulse(
						lampPathRef.current,
						lampDotRef.current,
						p.dbPulse >= 0 ? p.dbPulse : -1,
					);
					setCablePulse(tgPathRef.current, tgDotRef.current, p.telegramPulse);

					// 3. Server processing LED cascade
					serverLedRefs.current.forEach((led, idx) => {
						if (!led) return;
						const wave = Math.sin(
							Math.max(0, p.serverBusy * Math.PI * 2 - idx * 0.65),
						);
						led.style.opacity = (
							0.25 +
							Math.max(0, wave) * p.serverBusy * 0.75
						).toFixed(2);
					});

					// 4. Telegram antenna pulse rings
					if (tgRing1Ref.current && tgRing2Ref.current && tgLedRef.current) {
						const tgOn =
							p.telegramPulse >= 0 ? Math.sin(p.telegramPulse * Math.PI) : 0;
						tgRing1Ref.current.style.opacity = (tgOn * 0.85).toFixed(2);
						tgRing2Ref.current.style.opacity = (tgOn * 0.45).toFixed(2);
						tgLedRef.current.style.opacity = (0.25 + tgOn * 0.75).toFixed(2);
					}

					// 5. Physical Status Lamp ("Hadir Tepat Waktu")
					if (lampHaloRef.current && lampCoreRef.current) {
						lampHaloRef.current.style.opacity = (p.statusLamp * 0.34).toFixed(
							2,
						);
						lampCoreRef.current.style.opacity = (
							0.22 +
							p.statusLamp * 0.78
						).toFixed(2);
					}

					// 6. Discrete state transitions (log increment + toast visibility)
					if (p.toastVisible && !loggedThisCycleRef.current) {
						loggedThisCycleRef.current = true;
						setLogCount((c) => c + 1);
					}
					setToastOpen((prev) =>
						prev === p.toastVisible ? prev : p.toastVisible,
					);
					setLampActive((prev) =>
						prev === p.statusLamp > 0.35 ? prev : p.statusLamp > 0.35,
					);
				}
			}

			raf = window.requestAnimationFrame(tick);
		};

		raf = window.requestAnimationFrame(tick);
		return () => window.cancelAnimationFrame(raf);
	}, [inView, reducedMotion]);

	return (
		<div
			ref={stageRef}
			data-theme="light"
			className="adms-iso iso relative overflow-hidden rounded-[10px] border border-border bg-card"
		>
			{/* Top Plate Bar */}
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
				<div className="flex items-center gap-2 text-[11px] font-mono">
					<span className="font-semibold text-foreground">FIG 01</span>
					<span className="text-muted-foreground">/</span>
					<span className="text-muted-foreground">
						Arsitektur ADMS Push · TCP/IP
					</span>
				</div>
				<div className="inline-flex items-center gap-1.5 rounded-[4px] border border-[#bbf7d0] bg-[#f0fdf4] px-2 py-0.5 text-[11px] font-mono font-medium text-[#15803d]">
					<span className="h-1.5 w-1.5 rounded-full bg-[#16a34a]" />
					{lampActive ? "Hadir Tepat Waktu" : "Siaga Real-Time"}
				</div>
			</div>

			{/* Interactive Isometric Bench Stage */}
			<div className="relative px-3 pt-4 pb-2 sm:px-5">
				{/* Pop-up Notification Log Masuk (top-right inside card, never obscures sensor) */}
				<div
					data-open={toastOpen ? "true" : "false"}
					aria-live="polite"
					className="adms-toast absolute top-3 right-3 z-10 w-[230px] sm:w-[252px] rounded-[8px] border border-border bg-card/95 p-2.5 shadow-[0_8px_24px_-4px_rgba(15,23,42,0.12)] backdrop-blur-xs"
				>
					<div className="flex items-start gap-2">
						<div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border border-[#bbf7d0] bg-[#f0fdf4] text-[#16a34a]">
							<CheckCircle2 className="h-3.5 w-3.5" />
						</div>
						<div className="min-w-0 flex-1">
							<div className="flex items-center justify-between gap-1">
								<span className="text-[10px] font-mono font-semibold uppercase tracking-wider text-[#15803d]">
									{activeEvent.status}
								</span>
								<span className="text-[10px] font-mono tabular-nums text-muted-foreground">
									{activeEvent.timeWib}
								</span>
							</div>
							<p className="truncate text-xs font-semibold text-foreground">
								{activeEvent.employeeName}
							</p>
							<div className="mt-0.5 flex items-center justify-between text-[10px] text-muted-foreground">
								<span className="truncate">{activeEvent.unit}</span>
								<span className="inline-flex items-center gap-1 font-mono text-primary shrink-0">
									<Send className="h-2.5 w-2.5" />
									TG OK
								</span>
							</div>
						</div>
					</div>
				</div>

				<svg
					className="iso-svg w-full h-auto select-none"
					viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
					role="img"
					aria-label="Ilustrasi isometrik mesin absensi biometrik sidik jari yang terhubung lewat TCP/IP ADMS ke server backend, database PostgreSQL, dan bot Telegram"
				>
					{/* Back-to-front painter's order */}
					{base}
					{cables}

					{/* Live animated cable data pulses */}
					<g pointerEvents="none">
						<path
							ref={tcpPathRef}
							d={CABLES_ART.tcpIp.core}
							className="adms-pulse-beam"
							stroke="#1d4ed8"
							strokeWidth={2.4}
							style={{ opacity: 0 }}
						/>
						<circle
							ref={tcpDotRef}
							r={3.2}
							fill="#1d4ed8"
							stroke="#ffffff"
							strokeWidth={1.1}
							style={{ opacity: 0 }}
						/>

						<path
							ref={dbPathRef}
							d={CABLES_ART.dbBus.core}
							className="adms-pulse-beam"
							stroke="#2563eb"
							strokeWidth={2.2}
							style={{ opacity: 0 }}
						/>
						<circle
							ref={dbDotRef}
							r={2.8}
							fill="#2563eb"
							stroke="#ffffff"
							strokeWidth={1}
							style={{ opacity: 0 }}
						/>

						<path
							ref={lampPathRef}
							d={CABLES_ART.lampLead.core}
							className="adms-pulse-beam"
							stroke="#16a34a"
							strokeWidth={2.2}
							style={{ opacity: 0 }}
						/>
						<circle
							ref={lampDotRef}
							r={2.8}
							fill="#16a34a"
							stroke="#ffffff"
							strokeWidth={1}
							style={{ opacity: 0 }}
						/>

						<path
							ref={tgPathRef}
							d={CABLES_ART.tgLead.core}
							className="adms-pulse-beam"
							stroke="#0284c7"
							strokeWidth={2.2}
							style={{ opacity: 0 }}
						/>
						<circle
							ref={tgDotRef}
							r={2.8}
							fill="#0284c7"
							stroke="#ffffff"
							strokeWidth={1}
							style={{ opacity: 0 }}
						/>
					</g>

					{/* Back Row Assemblies */}
					{db}
					{server}
					{/* Live Server Processing LEDs */}
					<g pointerEvents="none">
						{SERVER_ART.ledPoints.map(([lx, ly], idx) => (
							<circle
								key={`${lx}-${ly}`}
								ref={(el) => {
									serverLedRefs.current[idx] = el;
								}}
								cx={lx}
								cy={ly}
								r={1.9}
								fill={idx === 0 ? "#16a34a" : "#1d4ed8"}
								style={{ opacity: 0.25 }}
							/>
						))}
					</g>

					{telegram}
					{/* Telegram Radio TX Rings + LED */}
					<g pointerEvents="none">
						<path
							ref={tgRing1Ref}
							d={TELEGRAM_ART.signalRings[0]}
							fill="none"
							stroke="#0284c7"
							strokeWidth={1.1}
							style={{ opacity: 0 }}
						/>
						<path
							ref={tgRing2Ref}
							d={TELEGRAM_ART.signalRings[1]}
							fill="none"
							stroke="#0284c7"
							strokeWidth={0.8}
							style={{ opacity: 0 }}
						/>
						<circle
							ref={tgLedRef}
							cx={TELEGRAM_ART.txLed[0]}
							cy={TELEGRAM_ART.txLed[1]}
							r={2}
							fill="#0284c7"
							style={{ opacity: 0.25 }}
						/>
					</g>

					{/* Front Row Assemblies */}
					{lamp}
					{/* Physical Status Lamp Glow ("Hadir Tepat Waktu") */}
					<g pointerEvents="none">
						<circle
							ref={lampHaloRef}
							cx={LAMP_ART.domeCenter[0]}
							cy={LAMP_ART.domeCenter[1]}
							r={20}
							fill="#16a34a"
							style={{ opacity: reducedMotion && lampActive ? 0.3 : 0 }}
						/>
						<circle
							ref={lampCoreRef}
							cx={LAMP_ART.domeCenter[0]}
							cy={LAMP_ART.domeCenter[1]}
							r={7.5}
							fill="#16a34a"
							stroke="#15803d"
							strokeWidth={1}
							style={{ opacity: reducedMotion && lampActive ? 1 : 0.22 }}
						/>
					</g>

					{terminal}

					{/* Optical Sensor Laser Sweep + Glow */}
					<g pointerEvents="none">
						<path
							ref={sensorGlowRef}
							d={TERMINAL_ART.sensorOutline}
							fill="#1d4ed8"
							style={{ opacity: 0 }}
						/>
						<line
							ref={laserRef}
							x1={TERMINAL_ART.scanStart[0][0]}
							y1={TERMINAL_ART.scanStart[0][1]}
							x2={TERMINAL_ART.scanStart[1][0]}
							y2={TERMINAL_ART.scanStart[1][1]}
							stroke="#1d4ed8"
							strokeWidth={1.8}
							strokeLinecap="round"
							style={{ opacity: 0 }}
						/>
					</g>

					{/* Interactive Hit Target over the Optical Fingerprint Prism */}
					{/* biome-ignore lint/a11y/useSemanticElements: SVG polygon hit-target inside <svg> cannot use HTML <button>; paired with button trigger below */}
					<polygon
						points={SENSOR_POLYGON}
						className="adms-sensor-hit"
						role="button"
						tabIndex={0}
						aria-label="Klik atau arahkan kursor ke sensor sidik jari untuk simulasi push ADMS"
						onMouseEnter={() => {
							if (cycleStartRef.current === null) triggerScan(true);
						}}
						onClick={() => triggerScan(true)}
						onKeyDown={(e) => {
							if (e.key === "Enter" || e.key === " ") {
								e.preventDefault();
								triggerScan(true);
							}
						}}
					/>
				</svg>
			</div>

			{/* Bottom Interaction Hint + Live Telemetry Readout */}
			<div className="flex flex-col gap-2 border-t border-border bg-muted/35 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
				<button
					type="button"
					onClick={() => triggerScan(true)}
					className="inline-flex items-center gap-1.5 self-start rounded-[6px] border border-primary/25 bg-primary-subtle px-2.5 py-1 text-[11px] font-medium text-primary transition-[transform,background-color] duration-150 hover:bg-primary/10 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/20"
				>
					<Fingerprint className="h-3.5 w-3.5" />
					Arahkan / Klik Sensor Sidik Jari
				</button>

				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-muted-foreground">
					<span className="inline-flex items-center gap-1">
						<Radio className="h-3 w-3 text-[#16a34a]" />
						Sync:{" "}
						<strong className="font-semibold text-foreground">
							{INITIAL_TELEMETRY.syncStatus}
						</strong>
					</span>
					<span>
						Latency{" "}
						<strong className="font-semibold text-foreground">
							{activeEvent.latencyMs}ms
						</strong>
					</span>
					<span>
						Log Today:{" "}
						<strong className="font-semibold text-foreground">
							{logCount}
						</strong>
					</span>
				</div>
			</div>
		</div>
	);
}
