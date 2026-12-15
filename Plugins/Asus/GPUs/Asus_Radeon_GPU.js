// Unofficial plugin: not made or endorsed by WhirlwindFX (SignalRGB), ASUS or AMD.
// It drives the ENE lighting controller of the Asus TUF Gaming Radeon RX 7900 XTX over SMBus.
// A wrong SMBus write can damage hardware: change this file only if you know the ENE protocol.
// It never writes to the controller's flash.
//
// The exported functions, the parameters and the calls to `bus` and `device` follow SignalRGB's plugin
// interface, so that SignalRGB and compatible hosts can load this plugin. The ENE register map is the one
// OpenRGB uses for these controllers.

export function Name() {
	return "Asus Radeon GPU";
}
export function Publisher() {
	return "N4TH4NOT";
}
export function Documentation() {
	return "troubleshooting/asus";
}
export function Type() {
	return "SMBUS";
}
export function Size() {
	// Room for as many LEDs as an ENE controller holds: Initialize then sets the card's own count.
	return [32, 1];
}
export function DefaultPosition() {
	return [192, 127];
}
export function DefaultScale() {
	return 12.5;
}
export function LedNames() {
	return ledNames;
}
export function LedPositions() {
	return ledPositions;
}
export function ConflictingProcesses() {
	// Armoury Crate's lighting service drives the same controller.
	return ["LightingService.exe"];
}
export function DeviceType() {
	return "gpu";
}
export function ImageUrl() {
	return "https://assets.signalrgb.com/devices/default/gpu.png";
}

// The host gives the plugin one global variable per parameter, named after its `property`.
export function ControllableParameters() {
	return [
		{
			property: "shutdownMode",
			group: "lighting",
			label: "Shutdown Mode",
			description: "What the card shows when the host stops: the shutdown color, or its own lighting again",
			type: "combobox",
			values: ["SignalRGB", "Hardware"],
			default: "Hardware",
		},
		{
			property: "shutdownColor",
			group: "lighting",
			label: "Shutdown Color",
			description: "Color the card shows when the host stops and Shutdown Mode is SignalRGB",
			min: "0",
			max: "360",
			type: "color",
			default: "#000000",
		},
		{
			property: "LightingMode",
			group: "lighting",
			label: "Lighting Mode",
			description: "Canvas follows the running effect; Forced shows one fixed color",
			type: "combobox",
			values: ["Canvas", "Forced"],
			default: "Canvas",
		},
		{
			property: "forcedColor",
			group: "lighting",
			label: "Forced Color",
			description: "Color the card shows when Lighting Mode is Forced",
			min: "0",
			max: "360",
			type: "color",
			default: "#ffffff",
		},
	];
}

let ledNames = [];
let ledPositions = [];

/** @type {EneController | undefined} The card's controller, once Initialize has found it. */
let controller;

/** The bytes last sent to the controller: an unchanged frame is not sent again. */
let lastFrame = [];

/**
 * Here `bus` reaches every address: each call takes the address first.
 * Nothing is written to a chip before it has shown the ENE signature.
 */
export function Scan(bus) {
	const card = bus.IsAMDGpuBus() ? cardOn(bus) : undefined;

	if (!card) {
		return [];
	}

	const where = `address 0x${card.Address.toString(16)}`;

	// A controller answers a plain read, or a read of its register 0x00 (OpenRGB's presence test).
	if (bus.ReadByteWithoutRegister(card.Address) < 0 && bus.ReadByte(card.Address, 0x00) < 0) {
		bus.log(`No controller answered at ${where}.`, { toFile: true });
		return [];
	}

	const chip = boundTo(bus, card.Address);

	if (!EneController.signatureOn(chip)) {
		bus.log(`The controller at ${where} is not an ENE controller.`, { toFile: true });
		return [];
	}

	const model = new EneController(chip).model();

	if (!(model in LAYOUTS)) {
		bus.log(`Unsupported ENE controller: [${model}].`, { toFile: true });
		return [];
	}

	bus.log(`Found ENE controller [${model}] for ${card.Name}.`, { toFile: true });
	return [card.Address];
}

export function Initialize() {
	const card = cardOn(bus);

	if (card) {
		device.setName(card.Name);
	}

	controller = new EneController(bus);
	const model = controller.model();
	const count = controller.useLayoutOf(model);
	device.log(`ENE controller ${model}: ${count} LEDs.`, { toFile: true });

	// The LEDs run from right to left on the canvas: LED 1 is at the right end.
	ledNames = Array.from({ length: count }, (_, led) => `LED ${led + 1}`);
	ledPositions = Array.from({ length: count }, (_, led) => [count - 1 - led, 0]);
	device.setControllableLeds(ledNames, ledPositions);
	device.setSize([Math.max(count, 1), 1]);

	lastFrame = [];
	controller.setDirectMode(true);
	sendFrame();
}

export function Render() {
	sendFrame();
}

/** @param {boolean} suspending true when the system goes to sleep. */
export function Shutdown(suspending) {
	if (suspending) {
		sendFrame("#000000"); // Dark while the system sleeps.
	} else if (shutdownMode === "SignalRGB") {
		sendFrame(shutdownColor);
	} else {
		RestoreHardwareMode();
	}
}

/**
 * Optional export: hands the lighting back to the controller, which runs again the effect
 * it loaded from its own memory at power-on. Nothing is saved to the controller.
 */
export function RestoreHardwareMode() {
	if (controller && !controller.setDirectMode(false)) {
		device.log("Could not hand the lighting back to the controller.", { toFile: true });
	}
}

export function BrandGPUList() {
	return CARDS;
}

/**
 * The cards this plugin drives: their PCI IDs and the SMBus address of their lighting controller.
 * BrandGPUList() hands this list to the host, which reads these keys.
 */
const CARDS = [
	{
		Name: "Asus TUF Radeon RX 7900 XTX Gaming OC",
		Vendor: 0x1002, // AMD
		Device: 0x744c, // Navi 31
		SubVendor: 0x1043, // ASUS
		SubDevice: 0x0506,
		Address: 0x67,
	},
];

/** The entry of CARDS for the card behind this bus, if this plugin drives it. */
function cardOn(bus) {
	const ids = [bus.Vendor(), bus.Product(), bus.SubVendor(), bus.SubDevice()].join(":");

	return CARDS.find((card) => [card.Vendor, card.Device, card.SubVendor, card.SubDevice].join(":") === ids);
}

/**
 * Sends one color per LED: `color` ("#rrggbb") on every LED when given, the forced color in Forced
 * lighting mode, otherwise the canvas under each LED.
 */
function sendFrame(color) {
	if (!controller || ledPositions.length === 0) {
		return;
	}

	const fixed = color || (LightingMode === "Forced" ? forcedColor : "");
	const fixedRgb = fixed ? parseColor(fixed) : null;
	// The controller takes each LED as red, blue, green.
	const frame = ledPositions.flatMap(([x, y]) => {
		const [red, green, blue] = fixedRgb ?? device.color(x, y);
		return [red, blue, green];
	});
	const unchanged = frame.length === lastFrame.length && frame.every((byte, n) => byte === lastFrame[n]);

	if (!unchanged && controller.writeColors(frame)) {
		lastFrame = frame;
	}
}

/** "#rrggbb" to [red, green, blue]. */
function parseColor(hex) {
	const value = parseInt(String(hex).replace("#", ""), 16) || 0;

	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** During Scan each bus call takes the address first: this gives the calls the address already. */
function boundTo(bus, address) {
	return {
		ReadByte: (command) => bus.ReadByte(address, command),
		WriteByte: (command, value) => bus.WriteByte(address, command, value),
		WriteWord: (command, word) => bus.WriteWord(address, command, word),
		WriteBlock: (command, size, data) => bus.WriteBlock(address, command, size, data),
	};
}

// An ENE controller's registers form a 16-bit space behind a pointer. SMBus command 0x00 sets the pointer
// (a word sent with its bytes swapped); then command 0x81 reads the register it points at, 0x01 writes it,
// and 0x03 writes a block from it onwards.
const SET_POINTER = 0x00;
const WRITE = 0x01;
const WRITE_BLOCK = 0x03;
const READ = 0x81;

// Registers.
const MODEL = 0x1000; // The controller's model, up to 16 characters.
const CONFIG = 0x1c00; // Configuration table, which holds the LED count.
const DIRECT_MODE = 0x8020; // 1: the LEDs show the direct colors; 0: the controller runs its own effect.
const COMMIT = 0x80a0; // Writing COMMIT_UNTIL_POWER_OFF here makes the changes take effect.
// The changes then last until power-off. The other value, 0xAA, would save them to the controller's flash:
// it is never sent.
const COMMIT_UNTIL_POWER_OFF = 0x01;

// Bytes per block write: whole LEDs, and with its length byte a block fits in an I2C block transfer (32 bytes).
const BLOCK_BYTES = 30;

// Where each controller model keeps its direct and effect colors, and which byte of the configuration table
// holds its LED count.
const FIRST_GENERATION = { direct: 0x8000, effect: 0x8010 };
const SECOND_GENERATION = { direct: 0x8100, effect: 0x8160 };
const LAYOUTS = {
	"LED-0116": { colors: FIRST_GENERATION, countAt: 0x02 },
	"DIMM_LED-0102": { colors: FIRST_GENERATION, countAt: 0x02 },
	"DIMM_LED-0103": { colors: FIRST_GENERATION, countAt: 0x02 },
	"AUMA0-E8K4-0101": { colors: FIRST_GENERATION, countAt: 0x02 },
	"AUDA0-E6K5-0101": { colors: SECOND_GENERATION, countAt: 0x02 },
	"AUMA0-E6K5-0104": { colors: SECOND_GENERATION, countAt: 0x02 },
	"AUMA0-E6K5-0105": { colors: SECOND_GENERATION, countAt: 0x02 },
	"AUMA0-E6K5-0106": { colors: SECOND_GENERATION, countAt: 0x02 },
	"AUMA0-E6K5-0008": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-0107": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-1107": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-1110": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-1111": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-1113": { colors: SECOND_GENERATION, countAt: 0x03 },
	"AUMA0-E6K5-1114": { colors: SECOND_GENERATION, countAt: 0x03 },
};

class EneController {
	/**
	 * @param chip Bus calls that take no address: the host's bus once Scan has chosen the address,
	 * or boundTo() during Scan.
	 */
	constructor(chip) {
		this.chip = chip;
		this.colors = undefined;
	}

	/** True when the chip's SMBus registers 0xA0 to 0xAF read back 0 to 15, as ENE controllers do. */
	static signatureOn(chip) {
		return [...Array(16).keys()].every((n) => chip.ReadByte(0xa0 + n) === n);
	}

	point(register) {
		return this.chip.WriteWord(SET_POINTER, ((register & 0xff) << 8) | ((register >> 8) & 0xff));
	}

	read(register) {
		return this.point(register) < 0 ? -1 : this.chip.ReadByte(READ);
	}

	write(register, value) {
		return this.point(register) < 0 ? -1 : this.chip.WriteByte(WRITE, value);
	}

	writeBlock(register, bytes) {
		return this.point(register) < 0 ? -1 : this.chip.WriteBlock(WRITE_BLOCK, bytes.length + 1, [bytes.length, ...bytes]);
	}

	/** The model the controller reports, such as "AUMA0-E6K5-1110". */
	model() {
		let model = "";

		for (let n = 0; n < 16; n++) {
			const code = this.read(MODEL + n);

			if (code <= 0) {
				break;
			}

			model += String.fromCharCode(code);
		}

		return model;
	}

	/** Takes the register layout of `model`, and returns the controller's LED count (0 for an unknown model). */
	useLayoutOf(model) {
		const layout = LAYOUTS[model];

		if (!layout) {
			return 0;
		}

		this.colors = layout.colors;
		const count = this.read(CONFIG + layout.countAt);
		// The direct colors end where the effect colors begin.
		const room = Math.floor((layout.colors.effect - layout.colors.direct) / 3);

		if (count < 0) {
			return 0;
		}

		if (count > room) {
			device.log(`The controller reports ${count} LEDs, but its color registers hold ${room}.`, { toFile: true });
			return room;
		}

		return count;
	}

	/**
	 * true: the LEDs show the colors writeColors() sends. false: the controller runs its own effect again.
	 * @returns {boolean} true when both writes went through.
	 */
	setDirectMode(on) {
		const mode = this.write(DIRECT_MODE, on ? 0x01 : 0x00);
		const commit = this.write(COMMIT, COMMIT_UNTIL_POWER_OFF);

		return mode >= 0 && commit >= 0;
	}

	/**
	 * Writes a frame, 3 bytes per LED, to the direct color registers.
	 * @returns {boolean} true when every block went through.
	 */
	writeColors(frame) {
		if (!this.colors) {
			return false;
		}

		let sent = true;

		for (let offset = 0; offset < frame.length; offset += BLOCK_BYTES) {
			if (this.writeBlock(this.colors.direct + offset, frame.slice(offset, offset + BLOCK_BYTES)) < 0) {
				sent = false;
			}
		}

		return sent;
	}
}
