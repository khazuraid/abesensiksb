import { Dots, FaceText, Line, Solid } from "@/components/iso/react/draw";
import {
	BASE_ART,
	CABLES_ART,
	DB_ART,
	LAMP_ART,
	SERVER_ART,
	TELEGRAM_ART,
	TERMINAL_ART,
} from "./geometry";
import { AdmsLive } from "./live";

const BASE_LAYER = (
	<g key="base">
		<path className="iso-halo" d={BASE_ART.halo} />
		{BASE_ART.feet.map((foot) => (
			<g key={foot.pad.outline}>
				<Solid paths={foot.pad} tone="lo" crease="faint" />
				<Solid paths={foot.collar} tone="mid" crease="faint" />
			</g>
		))}
		<Solid paths={BASE_ART.slab} tone="mid" crease="faint" />
		<Line d={BASE_ART.groove} tone="lo" />
		<Line d={BASE_ART.screwRings} tone="lo" />
		<Dots points={BASE_ART.screws} size={0.55} tone="mid" />
		<Solid paths={BASE_ART.plate} tone="lo" crease="none" />
		<Line d={BASE_ART.plateRules} tone="faint" />
		<Dots points={BASE_ART.plateScrews} size={0.45} tone="mid" />
		<Line d={BASE_ART.ticks.base} tone="faint" />
		<Line d={BASE_ART.ticks.minor} tone="lo" />
		<Line d={BASE_ART.ticks.major} tone="mid" />
	</g>
);

const CABLES_STATIC = (
	<g key="cables">
		<path className="adms-cable-channel" d={CABLES_ART.dbBus.channel} />
		<path className="adms-cable-core" d={CABLES_ART.dbBus.core} />
		<path className="adms-cable-channel" d={CABLES_ART.tgLead.channel} />
		<path className="adms-cable-core" d={CABLES_ART.tgLead.core} />
		<path className="adms-cable-channel" d={CABLES_ART.lampLead.channel} />
		<path className="adms-cable-core" d={CABLES_ART.lampLead.core} />
		<path className="adms-cable-channel" d={CABLES_ART.tcpIp.channel} />
		<path className="adms-cable-core" d={CABLES_ART.tcpIp.core} />
		{CABLES_ART.clips.map((clip) => (
			<Solid key={clip.outline} paths={clip} tone="mid" crease="faint" />
		))}
		<Solid paths={CABLES_ART.rj45Server} tone="mid" crease="faint" />
		<Solid paths={CABLES_ART.rj45Lamp} tone="mid" crease="faint" />
	</g>
);

const DB_LAYER = (
	<g key="db">
		<Solid paths={DB_ART.plinth} tone="lo" crease="faint" />
		<Dots points={DB_ART.plinthScrews} size={0.45} tone="mid" />
		{DB_ART.platters.map((platter) => (
			<Solid key={platter.outline} paths={platter} tone="mid" crease="faint" />
		))}
		<Line d={DB_ART.platterSeams} tone="lo" />
		<Solid paths={DB_ART.topCap} tone="hi" crease="faint" />
		<Line d={DB_ART.topRing} tone="lo" />
		<Solid paths={DB_ART.spindleHub} tone="mid" crease="faint" />
		<Dots points={DB_ART.statusDots} size={0.75} tone="mid" />
		<FaceText
			transform={DB_ART.labelMatrix}
			size={3.6}
			tone="mid"
			anchor="middle"
		>
			PGSQL
		</FaceText>
	</g>
);

const SERVER_LAYER = (
	<g key="server">
		{SERVER_ART.rails.map((rail) => (
			<Solid key={rail.outline} paths={rail} tone="lo" crease="faint" />
		))}
		<Solid paths={SERVER_ART.chassis} tone="hi" crease="faint" />
		<Line d={SERVER_ART.topRecess} tone="lo" />
		<Line d={SERVER_ART.baySeams} tone="faint" />
		<Line d={SERVER_ART.frontVents} tone="lo" />
		<Solid paths={SERVER_ART.knurledThumbL} tone="mid" crease="faint" />
		<Line d={SERVER_ART.knurledThumbLMark} tone="lo" />
		<Solid paths={SERVER_ART.knurledThumbR} tone="mid" crease="faint" />
		<Line d={SERVER_ART.knurledThumbRMark} tone="lo" />
		<Dots points={SERVER_ART.screws} size={0.5} tone="mid" />
		<FaceText
			transform={SERVER_ART.labelMatrix}
			size={4.2}
			tone="hi"
			anchor="middle"
		>
			ADMS PUSH
		</FaceText>
		<FaceText
			transform={SERVER_ART.subLabelMatrix}
			size={3.1}
			tone="mid"
			anchor="middle"
		>
			TCP/IP · 4370
		</FaceText>
	</g>
);

const TELEGRAM_LAYER = (
	<g key="telegram">
		<Solid paths={TELEGRAM_ART.plinth} tone="lo" crease="faint" />
		<Solid paths={TELEGRAM_ART.housing} tone="mid" crease="faint" />
		<Line d={TELEGRAM_ART.grille} tone="lo" />
		<Dots points={TELEGRAM_ART.screws} size={0.45} tone="mid" />
		<Solid paths={TELEGRAM_ART.antennaBase} tone="mid" crease="faint" />
		<Line d={TELEGRAM_ART.antennaKnurl} tone="lo" />
		<Line d={TELEGRAM_ART.antennaRod} tone="hi" />
		<circle
			cx={TELEGRAM_ART.antennaTip[0]}
			cy={TELEGRAM_ART.antennaTip[1]}
			r={2.1}
			fill="#ffffff"
			stroke="#0f172a"
			strokeWidth={0.8}
		/>
		<FaceText
			transform={TELEGRAM_ART.labelMatrix}
			size={3.3}
			tone="mid"
			anchor="middle"
		>
			BOT TG
		</FaceText>
	</g>
);

const LAMP_STATIC = (
	<g key="lamp-base">
		<Solid paths={LAMP_ART.plinth} tone="lo" crease="faint" />
		<Line d={LAMP_ART.plinthGroove} tone="faint" />
		<Dots points={LAMP_ART.screws} size={0.45} tone="mid" />
		<Solid paths={LAMP_ART.collar} tone="mid" crease="faint" />
		<Line d={LAMP_ART.collarKnurl} tone="lo" />
		<Solid paths={LAMP_ART.dome} tone="hi" crease="faint" />
		<Line d={LAMP_ART.domeRing} tone="lo" />
		<FaceText
			transform={LAMP_ART.labelMatrix}
			size={3.1}
			tone="mid"
			anchor="middle"
		>
			STATUS
		</FaceText>
	</g>
);

const TERMINAL_LAYER = (
	<g key="terminal">
		<Solid paths={CABLES_ART.rj45Terminal} tone="mid" crease="faint" />
		<Solid paths={TERMINAL_ART.stand} tone="lo" crease="faint" />
		<Dots points={TERMINAL_ART.standScrews} size={0.45} tone="mid" />
		<Solid paths={TERMINAL_ART.body} tone="hi" crease="faint" />
		<Line d={TERMINAL_ART.bodyGroove} tone="lo" />
		<Solid paths={TERMINAL_ART.lcdBezel} tone="mid" crease="faint" />
		<Line d={TERMINAL_ART.lcdScreen} tone="lo" />
		<Dots points={TERMINAL_ART.speakerDots} size={0.45} tone="mid" />
		<FaceText
			transform={TERMINAL_ART.lcdMatrix}
			size={3.8}
			tone="hi"
			anchor="middle"
		>
			07:28 WIB
		</FaceText>
		<FaceText
			transform={TERMINAL_ART.lcdSubMatrix}
			size={2.9}
			tone="mid"
			anchor="middle"
		>
			SIAP PINDAI
		</FaceText>
		{TERMINAL_ART.keypad.map((key) => (
			<Solid key={key.outline} paths={key} tone="mid" crease="faint" />
		))}
		{/* Lit Subject: Optical Fingerprint Sensor */}
		<Solid paths={TERMINAL_ART.sensorCradle} tone="hi" crease="faint" />
		<Solid paths={TERMINAL_ART.sensorGlass} tone="hi" crease="faint" lit />
		<Line d={TERMINAL_ART.sensorRidges} tone="blue" />
	</g>
);

export function AdmsArt() {
	return (
		<AdmsLive
			base={BASE_LAYER}
			cables={CABLES_STATIC}
			db={DB_LAYER}
			server={SERVER_LAYER}
			telegram={TELEGRAM_LAYER}
			lamp={LAMP_STATIC}
			terminal={TERMINAL_LAYER}
		/>
	);
}
