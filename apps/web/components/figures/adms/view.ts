import {
	boxCorners,
	type Flat,
	fitProjection,
	iso,
	type Plan,
	type Point3,
	type Projection,
} from "@/components/iso/iso-kit";

export const WIDTH = 640;
export const HEIGHT = 410;
export const AZIMUTH = 44;
export const ELEVATION = 30;

// Machined instrument bench baseplate (x: left->right, y: back->front, z: up)
export const BASE: Plan = { x: -162, y: -112, w: 324, d: 224, r: 10 };
export const FOOT_H = 6;
export const BASE_Z = 0;
export const BASE_H = 10;
export const DECK_Z = BASE_Z + BASE_H; // z = 10

// 1. Back-Left: PostgreSQL Storage Cylinder Stack (DB)
export const DB_PLINTH: Plan = { x: -140, y: -90, w: 74, d: 68, r: 5 };
export const DB_CX = -103;
export const DB_CY = -56;
export const DB_R = 25;
export const DB_Z0 = DECK_Z + 4;
export const DB_PLATTER_H = 11;
export const DB_GAP = 3;

// 2. Back-Center: ADMS Backend Server Rack Blade (TCP/IP + Push Engine)
export const SERVER_RAIL_L: Plan = { x: -46, y: -96, w: 8, d: 86, r: 2 };
export const SERVER_RAIL_R: Plan = { x: 48, y: -96, w: 8, d: 86, r: 2 };
export const SERVER: Plan = { x: -42, y: -92, w: 94, d: 78, r: 4 };
export const SERVER_Z = DECK_Z + 4;
export const SERVER_H = 38;
export const SERVER_TOP = SERVER_Z + SERVER_H;

// 3. Back-Right: Telegram Relay Transceiver + Status Lamp Turret
export const TG_BOX: Plan = { x: 74, y: -86, w: 68, d: 64, r: 4 };
export const TG_Z = DECK_Z + 4;
export const TG_H = 22;
export const TG_TOP = TG_Z + TG_H;
export const ANTENNA_X = 128;
export const ANTENNA_Y = -74;

// Status Lamp Turret ("Hadir Tepat Waktu") mounted front-right of deck
export const LAMP_PLINTH: Plan = { x: 74, y: 12, w: 68, d: 64, r: 5 };
export const LAMP_CX = 108;
export const LAMP_CY = 44;
export const LAMP_R = 16;
export const LAMP_Z = DECK_Z + 5;

// 4. Front-Left (Hero Subject): Biometric Fingerprint Terminal
export const TERM_STAND: Plan = { x: -134, y: 12, w: 128, d: 78, r: 5 };
export const TERM_BODY: Plan = { x: -128, y: 18, w: 116, d: 66, r: 5 };
export const TERM_Z = DECK_Z + 5;
export const TERM_H = 30;
export const TERM_TOP = TERM_Z + TERM_H;

// Recessed LCD screen on top-left of terminal
export const LCD_PLAN: Plan = { x: -119, y: 26, w: 50, d: 28, r: 2 };

// 3x4 keypad grid on front-left of terminal
export const KEYPAD_ORIGIN = { x: -118, y: 60 };

// Optical Fingerprint Prism (the lit interactive subject!) on right half of terminal
export const SENSOR_CRADLE: Plan = { x: -58, y: 28, w: 36, d: 46, r: 5 };
export const SENSOR_GLASS: Plan = { x: -53, y: 33, w: 26, d: 36, r: 3.5 };
export const SENSOR_CX = -40;
export const SENSOR_CY = 51;
export const SENSOR_Z = TERM_TOP + 3;

const BOUNDS: Point3[] = [
	...boxCorners(BASE, -FOOT_H, DECK_Z),
	...boxCorners(SERVER, SERVER_Z, SERVER_TOP + 12),
	...boxCorners(TERM_BODY, TERM_Z, TERM_TOP + 8),
	...boxCorners(LAMP_PLINTH, DECK_Z, LAMP_Z + 26),
	[ANTENNA_X, ANTENNA_Y, TG_TOP + 40],
];

export const P: Projection = fitProjection(BOUNDS, WIDTH, HEIGHT, {
	pad: 26,
	headroom: 14,
	azimuth: AZIMUTH,
	elevation: ELEVATION,
});

export const at = (point: Point3): Flat => iso(point, P);
