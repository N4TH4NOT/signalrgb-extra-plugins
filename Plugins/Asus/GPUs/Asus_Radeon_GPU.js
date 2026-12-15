// Unofficial plugin: not made or endorsed by WhirlwindFX (SignalRGB), ASUS or AMD.
// It talks to the card's ENE lighting controller over SMBus. A wrong SMBus write can damage
// hardware: change this file only if you know the ENE protocol. It never writes to the controller's flash.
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
	return [30, 1];
}
export function DefaultPosition() {
	return [192, 127];
}
export function DefaultScale() {
	return 12.5;
}
export function LedNames() {
	return vLedNames;
}
export function LedPositions() {
	return vLedPositions;
}
export function ConflictingProcesses() {
	return ["LightingService.exe"];
}
export function DeviceType() {
	return "gpu";
}
export function ImageUrl() {
	return "https://assets.signalrgb.com/devices/default/gpu.png";
}
/* global
shutdownMode:readonly
shutdownColor:readonly
LightingMode:readonly
forcedColor:readonly
*/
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
			default: "#009bde",
		},
	];
}

let vLedNames = [];
let vLedPositions = [];

/** @type {ENEController | undefined} */
let Controller;
let OldRGBData = [];

/** @param {FreeAddressBus} bus */
export function Scan(bus) {
	const FoundAddresses = [];

	if (!bus.IsAMDGpuBus()) {
		return FoundAddresses;
	}

	for (const GPU of AsusRadeonGPUIDs) {
		if (!GPU.MatchesBus(bus)) {
			continue;
		}

		const Access = FreeAddressAccess(bus, GPU.Address);

		// Same presence test as OpenRGB: the controller answers a plain read, or a read of register 0x00.
		if (bus.ReadByteWithoutRegister(GPU.Address) < 0 && bus.ReadByte(GPU.Address, 0x00) < 0) {
			bus.log(`No controller answered at address 0x${GPU.Address.toString(16)}.`, { toFile: true });
			continue;
		}

		if (!ENEController.HasSignature(Access)) {
			bus.log(`The controller at address 0x${GPU.Address.toString(16)} is not an ENE controller.`, { toFile: true });
			continue;
		}

		const ControllerName = new ENEController(Access).ReadDeviceName();

		if (!(ControllerName in ENEControllerLayouts)) {
			bus.log(`Unsupported ENE controller: [${ControllerName}].`, { toFile: true });
			continue;
		}

		bus.log(`Found ENE controller [${ControllerName}] for ${GPU.Name}.`, { toFile: true });
		FoundAddresses.push(GPU.Address);
	}

	return FoundAddresses;
}

export function Initialize() {
	SetGPUNameFromBusIds();

	Controller = new ENEController(bus);

	const ControllerName = Controller.ReadDeviceName();
	const LedCount = Controller.ReadLedCount(ControllerName);
	device.log(`Device Controller Identifier: ${ControllerName}`, { toFile: true });
	device.log(`Device LED Count: ${LedCount}`, { toFile: true });

	vLedNames = [];
	vLedPositions = [];

	for (let i = 0; i < LedCount; i++) {
		vLedNames.push(`LED ${i + 1}`);
		vLedPositions.push([LedCount - 1 - i, 0]);
	}

	device.setControllableLeds(vLedNames, vLedPositions);
	device.setSize([Math.max(LedCount, 1), 1]);

	OldRGBData = [];
	Controller.SetDirectMode(true);
	SendColors();
}

export function Render() {
	SendColors();
}

export function Shutdown(SystemSuspending) {
	if (SystemSuspending) {
		SendColors("#000000"); // Lights off while the system sleeps
	} else if (shutdownMode === "SignalRGB") {
		SendColors(shutdownColor);
	} else {
		RestoreHardwareMode();
	}
}

/**
 * Optional export: hands the lighting back to the controller, which runs again the effect
 * it loaded from its own memory at power-on. Nothing is saved to the controller.
 */
export function RestoreHardwareMode() {
	if (Controller && !Controller.SetDirectMode(false)) {
		device.log("Could not hand the lighting back to the controller.", { toFile: true });
	}
}

export function BrandGPUList() {
	return AsusRadeonGPUIDs;
}

function SetGPUNameFromBusIds() {
	for (const GPU of AsusRadeonGPUIDs) {
		if (GPU.MatchesBus(bus)) {
			device.setName(GPU.Name);
		}
	}
}

function SendColors(overrideColor) {
	if (!Controller || vLedPositions.length === 0) {
		return;
	}

	const RGBData = [];

	for (let iIdx = 0; iIdx < vLedPositions.length; iIdx++) {
		const iPxX = vLedPositions[iIdx][0];
		const iPxY = vLedPositions[iIdx][1];
		let color;

		if (overrideColor) {
			color = hexToRgb(overrideColor);
		} else if (LightingMode === "Forced") {
			color = hexToRgb(forcedColor);
		} else {
			color = device.color(iPxX, iPxY);
		}

		// ENE controllers take each LED as Red, Blue, Green.
		RGBData.push(color[0], color[2], color[1]);
	}

	const changed = RGBData.length !== OldRGBData.length || RGBData.some((value, index) => value !== OldRGBData[index]);

	if (changed && Controller.WriteDirectColors(RGBData)) {
		OldRGBData = RGBData;
	}
}

/**
 * Lets the ENE controller code run during Scan, where every bus call takes the address first.
 * @param {FreeAddressBus} bus
 * @param {number} address
 */
function FreeAddressAccess(bus, address) {
	return {
		ReadByte: (register) => bus.ReadByte(address, register),
		WriteByte: (register, value) => bus.WriteByte(address, register, value),
		WriteWord: (register, word) => bus.WriteWord(address, register, word),
		WriteBlock: (register, size, data) => bus.WriteBlock(address, register, size, data),
	};
}

// Register layout and LED count position for each ENE controller name, as OpenRGB's ENESMBusController reads them.
const ENEColorsV1 = { direct: 0x8000, effect: 0x8010 };
const ENEColorsV2 = { direct: 0x8100, effect: 0x8160 };
const ENEControllerLayouts = {
	"LED-0116": { colors: ENEColorsV1, ledCountIndex: 0x02 },
	"DIMM_LED-0102": { colors: ENEColorsV1, ledCountIndex: 0x02 },
	"DIMM_LED-0103": { colors: ENEColorsV1, ledCountIndex: 0x02 },
	"AUMA0-E8K4-0101": { colors: ENEColorsV1, ledCountIndex: 0x02 },
	"AUDA0-E6K5-0101": { colors: ENEColorsV2, ledCountIndex: 0x02 },
	"AUMA0-E6K5-0104": { colors: ENEColorsV2, ledCountIndex: 0x02 },
	"AUMA0-E6K5-0105": { colors: ENEColorsV2, ledCountIndex: 0x02 },
	"AUMA0-E6K5-0106": { colors: ENEColorsV2, ledCountIndex: 0x02 },
	"AUMA0-E6K5-0008": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-0107": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-1107": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-1110": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-1111": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-1113": { colors: ENEColorsV2, ledCountIndex: 0x03 },
	"AUMA0-E6K5-1114": { colors: ENEColorsV2, ledCountIndex: 0x03 },
};

class ENEController {
	/**
	 * @param {{ReadByte: Function, WriteByte: Function, WriteWord: Function, WriteBlock: Function}} access
	 * The fixed address bus, or FreeAddressAccess() during Scan.
	 */
	constructor(access) {
		this.access = access;
		this.registers = {
			deviceName: 0x1000,
			configTable: 0x1c00,
			directAccess: 0x8020,
			apply: 0x80a0,
		};
		// 0x01 applies a change until power-off. 0xAA would save it to the controller's flash: never used here.
		this.applyValue = 0x01;
		// Whole LEDs per block write: the block and its length byte stay within the 32 bytes of an I2C block transfer.
		this.maxBlockData = 30;
	}

	/** OpenRGB's test: SMBus registers 0xA0 to 0xAF of an ENE controller read back 0 to 15. */
	static HasSignature(access) {
		for (let i = 0; i < 16; i++) {
			if (access.ReadByte(0xa0 + i) !== i) {
				return false;
			}
		}

		return true;
	}

	selectRegister(register) {
		return this.access.WriteWord(0x00, ((register << 8) & 0xff00) | ((register >> 8) & 0x00ff));
	}

	readRegister(register) {
		if (this.selectRegister(register) < 0) {
			return -1;
		}

		return this.access.ReadByte(0x81);
	}

	writeRegister(register, value) {
		if (this.selectRegister(register) < 0) {
			return -1;
		}

		return this.access.WriteByte(0x01, value);
	}

	writeRegisterBlock(register, data) {
		if (this.selectRegister(register) < 0) {
			return -1;
		}

		return this.access.WriteBlock(0x03, data.length + 1, [data.length, ...data]);
	}

	ReadDeviceName() {
		const characters = [];

		for (let iIdx = 0; iIdx < 16; iIdx++) {
			const character = this.readRegister(this.registers.deviceName + iIdx);

			if (character <= 0) {
				break;
			}

			characters.push(character);
		}

		return String.fromCharCode(...characters);
	}

	ReadLedCount(controllerName) {
		const layout = ENEControllerLayouts[controllerName];

		if (!layout) {
			return 0;
		}

		this.colors = layout.colors;

		const ledCount = this.readRegister(this.registers.configTable + layout.ledCountIndex);
		// The direct color registers end where the effect color registers begin.
		const maxLedCount = Math.floor((layout.colors.effect - layout.colors.direct) / 3);

		if (ledCount < 0) {
			return 0;
		}

		if (ledCount > maxLedCount) {
			device.log(`Device returned out of bounds LED Count: ${ledCount}.`, { toFile: true });

			return maxLedCount;
		}

		return ledCount;
	}

	/**
	 * Direct mode on: the controller shows the colors written by WriteDirectColors.
	 * Direct mode off: it runs its own effect again.
	 * @returns {boolean} true when both writes went through.
	 */
	SetDirectMode(enabled) {
		const direct = this.writeRegister(this.registers.directAccess, enabled ? 0x01 : 0x00);
		const apply = this.writeRegister(this.registers.apply, this.applyValue);

		return direct >= 0 && apply >= 0;
	}

	/** @returns {boolean} true when every block went through. */
	WriteDirectColors(RGBData) {
		if (!this.colors) {
			return false;
		}

		let succeeded = true;

		for (let offset = 0; offset < RGBData.length; offset += this.maxBlockData) {
			const block = RGBData.slice(offset, offset + this.maxBlockData);

			if (this.writeRegisterBlock(this.colors.direct + offset, block) < 0) {
				succeeded = false;
			}
		}

		return succeeded;
	}
}

class GPUIdentifier {
	constructor(Vendor, SubVendor, Device, SubDevice, Address, Name, Model = "") {
		this.Vendor = Vendor;
		this.SubVendor = SubVendor;
		this.Device = Device;
		this.SubDevice = SubDevice;
		this.Address = Address;
		this.Name = Name;
		this.Model = Model;
	}

	MatchesBus(bus) {
		return (
			this.Vendor === bus.Vendor() &&
			this.SubVendor === bus.SubVendor() &&
			this.Device === bus.Product() &&
			this.SubDevice === bus.SubDevice()
		);
	}
}

class AsusRadeonGPUIdentifier extends GPUIdentifier {
	constructor(Device, SubDevice, Name, Model = "") {
		super(0x1002, 0x1043, Device, SubDevice, 0x67, Name, Model);
	}
}

class AMDGPUDeviceIds {
	constructor() {
		this.NAVI31 = 0x744c;
	}
}

class AsusRadeonDeviceIds {
	constructor() {
		this.RX7900XTX_TUF_GAMING_OC = 0x0506;
	}
}

const AMD = new AMDGPUDeviceIds();
const AsusRadeonID = new AsusRadeonDeviceIds();

const AsusRadeonGPUIDs = [
	new AsusRadeonGPUIdentifier(AMD.NAVI31, AsusRadeonID.RX7900XTX_TUF_GAMING_OC, "Asus TUF Radeon RX 7900 XTX Gaming OC"),
];

/** "#rrggbb" to [red, green, blue]. */
function hexToRgb(hex) {
	const value = parseInt(String(hex).replace("#", ""), 16) || 0;

	return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}
