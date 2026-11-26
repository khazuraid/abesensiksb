import {
	corners,
	cylinder,
	dotGrid,
	type Flat,
	insetPlan,
	joinPaths,
	knurl,
	lineOnTop,
	onTop,
	type Plan,
	type Point3,
	pathOf,
	planOutline,
	pointsAt,
	ring,
	rise,
	type SolidPaths,
	segment,
	sideArc,
	slabOf,
	topMatrix,
} from "@/components/iso/iso-kit";
import {
	ANTENNA_X,
	ANTENNA_Y,
	at,
	BASE,
	BASE_H,
	BASE_Z,
	DB_CX,
	DB_CY,
	DB_GAP,
	DB_PLATTER_H,
	DB_PLINTH,
	DB_R,
	DB_Z0,
	DECK_Z,
	FOOT_H,
	KEYPAD_ORIGIN,
	LAMP_CX,
	LAMP_CY,
	LAMP_PLINTH,
	LAMP_R,
	LAMP_Z,
	LCD_PLAN,
	P,
	SENSOR_CRADLE,
	SENSOR_CX,
	SENSOR_CY,
	SENSOR_GLASS,
	SENSOR_Z,
	SERVER,
	SERVER_H,
	SERVER_RAIL_L,
	SERVER_RAIL_R,
	SERVER_TOP,
	SERVER_Z,
	TERM_BODY,
	TERM_H,
	TERM_STAND,
	TERM_TOP,
	TERM_Z,
	TG_BOX,
	TG_H,
	TG_TOP,
	TG_Z,
} from "./view";

function buildFeet() {
	const inset = 18;
	const positions = corners(BASE, inset);
	return positions.map(([fx, fy]) => ({
		pad: cylinder(fx, fy, 11, -FOOT_H, 2.5, P, 32, 0.4),
		collar: cylinder(fx, fy, 8.2, -FOOT_H + 2.5, FOOT_H - 2.5, P, 32, 0.3),
	}));
}

function buildTicksAlongFront(): {
	base: string;
	minor: string;
	major: string;
} {
	const y = BASE.y + BASE.d - 5.5;
	const xStart = -126;
	const xEnd = 126;
	const step = 6;
	const minor: string[] = [];
	const major: string[] = [];
	for (let x = xStart, idx = 0; x <= xEnd; x += step, idx++) {
		const isMajor = idx % 5 === 0;
		const len = isMajor ? 5 : 2.6;
		const seg = lineOnTop([x, y], [x, y - len], DECK_Z, P);
		(isMajor ? major : minor).push(seg);
	}
	return {
		base: lineOnTop([xStart, y], [xEnd, y], DECK_Z, P),
		minor: joinPaths(minor),
		major: joinPaths(major),
	};
}

// 1. Machined Bench Baseplate
const baseGroove = insetPlan(BASE, 6);
const basePlate: Plan = { x: -146, y: 95, w: 62, d: 10, r: 1.5 };
const baseScrews = corners(BASE, 11);

export const BASE_ART = {
	halo: planOutline(BASE, -FOOT_H, P),
	feet: buildFeet(),
	slab: slabOf(BASE, BASE_Z, BASE_H, P, 8, 1.1),
	groove: planOutline(baseGroove, DECK_Z, P),
	screwRings: joinPaths(
		baseScrews.map(([x, y]) => ring(x, y, 2.6, DECK_Z, P, 16)),
	),
	screws: pointsAt(
		baseScrews.map(([x, y]) => [x, y, DECK_Z]),
		P,
	),
	plate: slabOf(basePlate, DECK_Z, 1.2, P, 8, 0.2),
	plateRules: joinPaths([
		lineOnTop(
			[basePlate.x + 6, basePlate.y + 3.2],
			[basePlate.x + basePlate.w - 6, basePlate.y + 3.2],
			DECK_Z + 1.2,
			P,
		),
		lineOnTop(
			[basePlate.x + 6, basePlate.y + 6.4],
			[basePlate.x + basePlate.w - 18, basePlate.y + 6.4],
			DECK_Z + 1.2,
			P,
		),
	]),
	plateScrews: pointsAt(
		[
			[basePlate.x + 3, basePlate.y + 5, DECK_Z + 1.2],
			[basePlate.x + basePlate.w - 3, basePlate.y + 5, DECK_Z + 1.2],
		],
		P,
	),
	ticks: buildTicksAlongFront(),
	badgeMatrix: topMatrix([basePlate.x + 31, basePlate.y + 5], DECK_Z + 1.3, P),
};

// 2. Cable Routes (TCP/IP ADMS Ethernet, DB Bus, Telegram Telemetry Lead)
const CABLE_TERMINAL_TO_SERVER: Point3[] = [
	[-12, 42, DECK_Z + 2.2],
	[14, 42, DECK_Z + 2.2],
	[14, 2, DECK_Z + 2.2],
	[4, 2, DECK_Z + 2.2],
	[4, -14, DECK_Z + 2.2],
];

const CABLE_SERVER_TO_DB: Point3[] = [
	[-42, -56, DECK_Z + 3],
	[-66, -56, DECK_Z + 3],
	[-76, -56, DECK_Z + 3],
];

const CABLE_SERVER_TO_LAMP_AND_TG: Point3[] = [
	[52, -54, DECK_Z + 2.2],
	[74, -54, DECK_Z + 2.2],
];

const CABLE_SERVER_TO_LAMP: Point3[] = [
	[52, -26, DECK_Z + 2.2],
	[62, -26, DECK_Z + 2.2],
	[62, 44, DECK_Z + 2.2],
	[74, 44, DECK_Z + 2.2],
];

function cableConduit(points: Point3[]): {
	channel: string;
	core: string;
	ends: Flat[];
} {
	const pts = points.map((pt) => at(pt));
	return {
		channel: pathOf(pts),
		core: pathOf(pts),
		ends: [pts[0]!, pts[pts.length - 1]!],
	};
}

export const CABLES_ART = {
	tcpIp: cableConduit(CABLE_TERMINAL_TO_SERVER),
	dbBus: cableConduit(CABLE_SERVER_TO_DB),
	tgLead: cableConduit(CABLE_SERVER_TO_LAMP_AND_TG),
	lampLead: cableConduit(CABLE_SERVER_TO_LAMP),
	// Bolted saddle clips pinning the Ethernet conduit to the bench
	clips: [
		slabOf({ x: -1, y: 38, w: 7, d: 8, r: 1 }, DECK_Z, 3.6, P, 8, 0.3),
		slabOf({ x: 10, y: 18, w: 8, d: 7, r: 1 }, DECK_Z, 3.6, P, 8, 0.3),
		slabOf({ x: 58, y: 4, w: 8, d: 7, r: 1 }, DECK_Z, 3.6, P, 8, 0.3),
	],
	// RJ45 connector boots at terminal exit and server ingress
	rj45Terminal: slabOf(
		{ x: -16, y: 37, w: 8, d: 10, r: 1 },
		DECK_Z,
		6.5,
		P,
		8,
		0.3,
	),
	rj45Server: slabOf(
		{ x: -1, y: -17, w: 10, d: 7, r: 1 },
		DECK_Z,
		6.5,
		P,
		8,
		0.3,
	),
	rj45Lamp: slabOf({ x: 69, y: 39, w: 7, d: 10, r: 1 }, DECK_Z, 5.2, P, 8, 0.3),
};

// 3. Back-Left: PostgreSQL RAID Storage Platter Stack
const dbScrews = corners(DB_PLINTH, 6);
const dbPlatterZ = [
	DB_Z0,
	DB_Z0 + DB_PLATTER_H + DB_GAP,
	DB_Z0 + (DB_PLATTER_H + DB_GAP) * 2,
];
const dbTopZ = dbPlatterZ[2]! + DB_PLATTER_H;

export const DB_ART = {
	plinth: slabOf(DB_PLINTH, DECK_Z, 4, P, 8, 0.5),
	plinthScrews: pointsAt(
		dbScrews.map(([x, y]) => [x, y, DECK_Z + 4]),
		P,
	),
	platters: dbPlatterZ.map((z) =>
		cylinder(DB_CX, DB_CY, DB_R, z, DB_PLATTER_H, P, 32, 0.6),
	),
	platterSeams: joinPaths(
		dbPlatterZ.map((z) =>
			sideArc(DB_CX, DB_CY, DB_R, z + DB_PLATTER_H * 0.5, P),
		),
	),
	topCap: cylinder(DB_CX, DB_CY, DB_R - 4, dbTopZ, 3.2, P, 32, 0.4),
	spindleHub: cylinder(DB_CX, DB_CY, 6.5, dbTopZ + 3.2, 2.2, P, 24, 0.3),
	topRing: ring(DB_CX, DB_CY, DB_R - 9, dbTopZ + 3.2, P, 28),
	statusDots: pointsAt(
		[
			[DB_CX - 16, DB_CY + 14, dbTopZ + 3.3],
			[DB_CX - 10, DB_CY + 17, dbTopZ + 3.3],
			[DB_CX - 4, DB_CY + 18.5, dbTopZ + 3.3],
		],
		P,
	),
	labelMatrix: topMatrix([DB_CX, DB_CY + 12], dbTopZ + 3.4, P),
};

// 4. Back-Center: ADMS Backend Server Blade
const serverScrews = corners(SERVER, 6);
const serverBaySeams: string[] = [];
for (let i = 1; i <= 3; i++) {
	const x = SERVER.x + (SERVER.w / 4) * i;
	serverBaySeams.push(
		lineOnTop([x, SERVER.y + 8], [x, SERVER.y + SERVER.d - 8], SERVER_TOP, P),
	);
}
// Front intake vent slots on the server's +y face
const serverVents: string[] = [];
for (let i = 0; i < 6; i++) {
	const x = SERVER.x + 12 + i * 7;
	serverVents.push(
		segment(
			[x, SERVER.y + SERVER.d, SERVER_Z + 9],
			[x, SERVER.y + SERVER.d, SERVER_TOP - 8],
			P,
		),
	);
}

export const SERVER_ART = {
	rails: [
		slabOf(SERVER_RAIL_L, DECK_Z, 4, P, 8, 0.4),
		slabOf(SERVER_RAIL_R, DECK_Z, 4, P, 8, 0.4),
	],
	chassis: slabOf(SERVER, SERVER_Z, SERVER_H, P, 8, 0.9),
	topRecess: planOutline(insetPlan(SERVER, 7), SERVER_TOP, P),
	baySeams: joinPaths(serverBaySeams),
	frontVents: joinPaths(serverVents),
	knurledThumbL: cylinder(
		SERVER.x + 10,
		SERVER.y + SERVER.d - 8,
		4.2,
		SERVER_TOP,
		4.5,
		P,
		24,
		0.3,
	),
	knurledThumbLMark: knurl(
		SERVER.x + 10,
		SERVER.y + SERVER.d - 8,
		4.2,
		SERVER_TOP,
		SERVER_TOP + 4.5,
		14,
		P,
	),
	knurledThumbR: cylinder(
		SERVER.x + SERVER.w - 10,
		SERVER.y + SERVER.d - 8,
		4.2,
		SERVER_TOP,
		4.5,
		P,
		24,
		0.3,
	),
	knurledThumbRMark: knurl(
		SERVER.x + SERVER.w - 10,
		SERVER.y + SERVER.d - 8,
		4.2,
		SERVER_TOP,
		SERVER_TOP + 4.5,
		14,
		P,
	),
	screws: pointsAt(
		serverScrews.map(([x, y]) => [x, y, SERVER_TOP]),
		P,
	),
	// Live status LED array on top front edge of server
	ledPoints: pointsAt(
		[
			[SERVER.x + 26, SERVER.y + SERVER.d - 10, SERVER_TOP + 0.5],
			[SERVER.x + 36, SERVER.y + SERVER.d - 10, SERVER_TOP + 0.5],
			[SERVER.x + 46, SERVER.y + SERVER.d - 10, SERVER_TOP + 0.5],
			[SERVER.x + 56, SERVER.y + SERVER.d - 10, SERVER_TOP + 0.5],
		],
		P,
	),
	labelMatrix: topMatrix(
		[SERVER.x + SERVER.w / 2, SERVER.y + 24],
		SERVER_TOP + 0.3,
		P,
	),
	subLabelMatrix: topMatrix(
		[SERVER.x + SERVER.w / 2, SERVER.y + 39],
		SERVER_TOP + 0.3,
		P,
	),
};

// 5. Back-Right: Telegram Relay Transceiver Module
const tgScrews = corners(TG_BOX, 5);
const tgGrilleLines: string[] = [];
for (let i = 0; i < 4; i++) {
	const y = TG_BOX.y + 14 + i * 7;
	tgGrilleLines.push(
		lineOnTop([TG_BOX.x + 10, y], [TG_BOX.x + 42, y], TG_TOP, P),
	);
}

export const TELEGRAM_ART = {
	plinth: slabOf(
		{
			x: TG_BOX.x - 3,
			y: TG_BOX.y - 3,
			w: TG_BOX.w + 6,
			d: TG_BOX.d + 6,
			r: 5,
		},
		DECK_Z,
		4,
		P,
		8,
		0.4,
	),
	housing: slabOf(TG_BOX, TG_Z, TG_H, P, 8, 0.7),
	grille: joinPaths(tgGrilleLines),
	screws: pointsAt(
		tgScrews.map(([x, y]) => [x, y, TG_TOP]),
		P,
	),
	antennaBase: cylinder(ANTENNA_X, ANTENNA_Y, 5, TG_TOP, 5, P, 24, 0.3),
	antennaKnurl: knurl(ANTENNA_X, ANTENNA_Y, 5, TG_TOP, TG_TOP + 5, 14, P),
	antennaRod: rise([ANTENNA_X, ANTENNA_Y], TG_TOP + 5, TG_TOP + 34, P),
	antennaTip: at([ANTENNA_X, ANTENNA_Y, TG_TOP + 34]),
	// Concentric signal arcs radiating near antenna tip (revealed during pulse)
	signalRings: [
		ring(ANTENNA_X, ANTENNA_Y, 6, TG_TOP + 32, P, 24),
		ring(ANTENNA_X, ANTENNA_Y, 12, TG_TOP + 32, P, 28),
	],
	txLed: at([TG_BOX.x + 16, TG_BOX.y + TG_BOX.d - 10, TG_TOP + 0.4]),
	labelMatrix: topMatrix([TG_BOX.x + 26, TG_BOX.y + 49], TG_TOP + 0.3, P),
};

// 6. Front-Right: Physical Status Lamp Turret ("Hadir Tepat Waktu")
const lampScrews = corners(LAMP_PLINTH, 6);

export const LAMP_ART = {
	plinth: slabOf(LAMP_PLINTH, DECK_Z, 5, P, 8, 0.6),
	plinthGroove: planOutline(insetPlan(LAMP_PLINTH, 5), DECK_Z + 5, P),
	screws: pointsAt(
		lampScrews.map(([x, y]) => [x, y, DECK_Z + 5]),
		P,
	),
	collar: cylinder(LAMP_CX, LAMP_CY, LAMP_R + 3, LAMP_Z, 5.5, P, 32, 0.5),
	collarKnurl: knurl(LAMP_CX, LAMP_CY, LAMP_R + 3, LAMP_Z, LAMP_Z + 5.5, 22, P),
	dome: cylinder(LAMP_CX, LAMP_CY, LAMP_R - 1, LAMP_Z + 5.5, 11, P, 32, 0.9),
	domeRing: ring(LAMP_CX, LAMP_CY, LAMP_R - 5.5, LAMP_Z + 16.5, P, 28),
	domeCenter: at([LAMP_CX, LAMP_CY, LAMP_Z + 16.5]),
	labelMatrix: topMatrix(
		[LAMP_CX, LAMP_PLINTH.y + LAMP_PLINTH.d - 8],
		DECK_Z + 5.2,
		P,
	),
};

// 7. Front-Left (Hero Subject): Biometric Fingerprint Terminal
function buildKeypad(): SolidPaths[] {
	const keys: SolidPaths[] = [];
	const kw = 9.5;
	const kd = 5.2;
	const gx = 12.2;
	const gy = 7.4;
	for (let row = 0; row < 3; row++) {
		for (let col = 0; col < 4; col++) {
			keys.push(
				slabOf(
					{
						x: KEYPAD_ORIGIN.x + col * gx,
						y: KEYPAD_ORIGIN.y + row * gy,
						w: kw,
						d: kd,
						r: 1,
					},
					TERM_TOP,
					1.8,
					P,
					6,
					0.2,
				),
			);
		}
	}
	return keys;
}

function buildFingerprintRidges(): string {
	// Elliptical concentric biometric ridges inside the optical glass prism
	const z = SENSOR_Z + 0.2;
	const radii = [3.2, 6.0, 8.8, 11.4];
	const paths: string[] = [];
	for (const r of radii) {
		const pts: [number, number][] = [];
		const steps = 20;
		for (let i = 0; i <= steps; i++) {
			const angle = -Math.PI * 0.85 + (i / steps) * Math.PI * 1.7;
			pts.push([
				SENSOR_CX + Math.cos(angle) * r * 0.78,
				SENSOR_CY + Math.sin(angle) * r * 1.08,
			]);
		}
		paths.push(onTop(pts, z, P, false));
	}
	return joinPaths(paths);
}

const termScrews = corners(TERM_STAND, 5);
const lcdInner = insetPlan(LCD_PLAN, 2.5);

export const TERMINAL_ART = {
	stand: slabOf(TERM_STAND, DECK_Z, 5, P, 8, 0.6),
	standScrews: pointsAt(
		termScrews.map(([x, y]) => [x, y, DECK_Z + 5]),
		P,
	),
	body: slabOf(TERM_BODY, TERM_Z, TERM_H, P, 8, 1.0),
	bodyGroove: planOutline(insetPlan(TERM_BODY, 4.5), TERM_TOP, P),
	// Recessed LCD Display
	lcdBezel: slabOf(LCD_PLAN, TERM_TOP, 1.8, P, 8, 0.25),
	lcdScreen: planOutline(lcdInner, TERM_TOP + 1.8, P),
	lcdMatrix: topMatrix([LCD_PLAN.x + 25, LCD_PLAN.y + 13], TERM_TOP + 2, P),
	lcdSubMatrix: topMatrix([LCD_PLAN.x + 25, LCD_PLAN.y + 22], TERM_TOP + 2, P),
	// Speaker grille dots beside LCD
	speakerDots: dotGrid(
		LCD_PLAN.x + 2,
		LCD_PLAN.y - 3,
		7,
		1,
		3.2,
		TERM_TOP + 0.1,
		P,
	),
	// 3x4 tactile keypad keys
	keypad: buildKeypad(),
	// Optical Fingerprint Sensor Cradle + Lit Prism
	sensorCradle: slabOf(SENSOR_CRADLE, TERM_TOP, 3, P, 8, 0.5),
	sensorGlass: slabOf(SENSOR_GLASS, TERM_TOP + 1.4, 1.8, P, 8, 0.35),
	sensorOutline: planOutline(SENSOR_GLASS, SENSOR_Z, P),
	sensorRidges: buildFingerprintRidges(),
	// Laser scan sweep bounds across the glass prism
	scanStart: [
		at([SENSOR_GLASS.x + 2, SENSOR_GLASS.y + 3, SENSOR_Z + 0.3]),
		at([
			SENSOR_GLASS.x + SENSOR_GLASS.w - 2,
			SENSOR_GLASS.y + 3,
			SENSOR_Z + 0.3,
		]),
	] as [Flat, Flat],
	scanEnd: [
		at([
			SENSOR_GLASS.x + 2,
			SENSOR_GLASS.y + SENSOR_GLASS.d - 3,
			SENSOR_Z + 0.3,
		]),
		at([
			SENSOR_GLASS.x + SENSOR_GLASS.w - 2,
			SENSOR_GLASS.y + SENSOR_GLASS.d - 3,
			SENSOR_Z + 0.3,
		]),
	] as [Flat, Flat],
	sensorHitPoints: [
		at([SENSOR_CRADLE.x, SENSOR_CRADLE.y, SENSOR_Z]),
		at([SENSOR_CRADLE.x + SENSOR_CRADLE.w, SENSOR_CRADLE.y, SENSOR_Z]),
		at([
			SENSOR_CRADLE.x + SENSOR_CRADLE.w,
			SENSOR_CRADLE.y + SENSOR_CRADLE.d,
			SENSOR_Z,
		]),
		at([SENSOR_CRADLE.x, SENSOR_CRADLE.y + SENSOR_CRADLE.d, SENSOR_Z]),
	],
};
