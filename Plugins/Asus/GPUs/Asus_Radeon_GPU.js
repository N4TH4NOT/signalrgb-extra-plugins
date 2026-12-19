// Modifying SMBUS Plugins is -DANGEROUS- and can -DESTROY- devices.
// Unofficial plugin, not made or endorsed by WhirlwindFX, ASUS or AMD. It drives the card's ENE lighting
// controller the way SignalRGB's Asus GPU and ENE RAM plugins do, and never writes to the controller's flash.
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
			description:
				"Sets whether the device should follow SignalRGB shutdown color, or go back to hardware lighting",
			type: "combobox",
			values: ["SignalRGB", "Hardware"],
			default: "Hardware",
		},
		{
			property: "shutdownColor",
			group: "lighting",
			label: "Shutdown Color",
			description:
				"This color is applied to the device when the System, or SignalRGB is shutting down",
			min: "0",
			max: "360",
			type: "color",
			default: "#000000",
		},
		{
			property: "LightingMode",
			group: "lighting",
			label: "Lighting Mode",
			description:
				"Determines where the device's RGB comes from. Canvas will pull from the active Effect, " +
				"while Forced will override it to a specific color",
			type: "combobox",
			values: ["Canvas", "Forced"],
			default: "Canvas",
		},
		{
			property: "forcedColor",
			group: "lighting",
			label: "Forced Color",
			description:
				"The color used when 'Forced' Lighting Mode is enabled",
			min: "0",
			max: "360",
			type: "color",
			default: "#009bde",
		},
	];
}

let vLedNames = [];
/** @type {LedPosition[]} */
let vLedPositions = [];

/** @type {ENEGPUController | undefined} */
let ENE;
let OldRGBData = [];
let refreshColors = false;

/** @param {FreeAddressBus} bus */
export function Scan(bus) {
	const FoundAddresses = [];

	// Skip any non AMD GPU Busses. SignalRGB's bus types lack IsAMDGpuBus(), which its ASRock GPU plugin uses too.
	if (!bus.IsAMDGpuBus()) {
		return [];
	}

	for (const AsusGPUID of AsusRadeonGPUIDs) {
		if (
			AsusGPUID.Vendor === bus.Vendor() &&
			AsusGPUID.SubVendor === bus.SubVendor() &&
			AsusGPUID.Device === bus.Product() &&
			AsusGPUID.SubDevice === bus.SubDevice()
		) {
			// Interface here must be of a Free Address Type.
			const Controller = new ENEGPUController(new ENEInterfaceFree(bus));

			// This test only reads: nothing is written to a chip that isn't an ENE controller.
			if (!Controller.checkForValidENERegisters(AsusGPUID.Address)) {
				continue;
			}

			if (!Controller.TestDeviceModel(AsusGPUID.Address)) {
				continue;
			}

			bus.log(`Found ENE Controller for ${AsusGPUID.Name} on Address: [${AsusGPUID.Address}]`, { toFile: true });
			FoundAddresses.push(AsusGPUID.Address);
		}
	}

	return FoundAddresses;
}

export function Initialize() {
	// Interface here must be of a Fixed Type.
	ENE = new ENEGPUController(new ENEInterfaceFixed(bus));

	SetGPUNameFromBusIds();
	ENE.getDeviceInformation();
	ENE.setLEDArrays();

	// The controller may have lost its colors (sleep, restart): the next frame is sent whole.
	OldRGBData = [];

	// Without LEDs to drive, the card keeps its own lighting.
	if (ENE.config.deviceLEDCount > 0) {
		ENE.SetDirectMode(true);
	}
}

export function Render() {
	sendColors();
}

export function Shutdown(SystemSuspending) {
	if (SystemSuspending) {
		sendColors("#000000"); // Go Dark on System Sleep/Shutdown
	} else {
		if (shutdownMode === "SignalRGB") {
			sendColors(shutdownColor);
		} else {
			RestoreHardwareMode();
		}
	}
}

/**
 * Optional export, which SignalRGB does not call: hands the lighting back to the controller, which runs again
 * the effect it loaded from its own memory at power on. Nothing is saved to the controller.
 */
export function RestoreHardwareMode() {
	if (ENE && !ENE.SetDirectMode(false)) {
		device.log("Could not hand the lighting back to the controller.", { toFile: true });
	}
}

function SetGPUNameFromBusIds() {
	for (const AsusGPUID of AsusRadeonGPUIDs) {
		if (
			AsusGPUID.Vendor === bus.Vendor() &&
			AsusGPUID.SubVendor === bus.SubVendor() &&
			AsusGPUID.Device === bus.Product() &&
			AsusGPUID.SubDevice === bus.SubDevice()
		) {
			device.setName(AsusGPUID.Name);
		}
	}
}

function sendColors(overrideColor) {
	if (!ENE) {
		return;
	}

	const RGBData = [];

	for (const [iIdx, [iPxX, iPxY]] of vLedPositions.entries()) {
		let color;

		if (overrideColor) {
			color = hexToRgb(overrideColor);
		} else if (LightingMode === "Forced") {
			color = hexToRgb(forcedColor);
		} else {
			color = device.color(iPxX, iPxY);
		}

		// ENE controllers take each LED as Red, Blue, Green.
		const iLedIdx = iIdx * 3;
		RGBData[iLedIdx] = color[0];
		RGBData[iLedIdx + 1] = color[2];
		RGBData[iLedIdx + 2] = color[1];

		if (
			OldRGBData[iLedIdx] !== RGBData[iLedIdx] ||
			OldRGBData[iLedIdx + 1] !== RGBData[iLedIdx + 1] ||
			OldRGBData[iLedIdx + 2] !== RGBData[iLedIdx + 2]
		) {
			refreshColors = true;
			OldRGBData[iLedIdx] = RGBData[iLedIdx];
			OldRGBData[iLedIdx + 1] = RGBData[iLedIdx + 1];
			OldRGBData[iLedIdx + 2] = RGBData[iLedIdx + 2];
		}
	}

	// A frame that did not go through is sent again with the next one.
	if (refreshColors && ENE.SendRGBData(RGBData)) {
		refreshColors = false;
	}
}

class ENEInterface {
	constructor(bus) {
		this.bus = bus;
	}
	ReadRegister() {
		this.bus.log("Unimplemented Virtual Function!");

		return -1;
	}
	WriteRegister() {
		this.bus.log("Unimplemented Virtual Function!");

		return false;
	}
	WriteBlock() {
		this.bus.log("Unimplemented Virtual Function!");

		return false;
	}
}

// On a graphics card bus, the register pointer goes out as a two byte block, high byte first,
// as SignalRGB's Asus GPU plugin sends it.
class ENEInterfaceFree extends ENEInterface {
	ReadRegister(address, register) {
		if (this.bus.WriteBlock(address, 0x00, 2, [(register >> 8) & 0xff, register & 0xff]) < 0) {
			return -1;
		}

		return this.bus.ReadByte(address, 0x81);
	}
}

class ENEInterfaceFixed extends ENEInterface {
	SetPointer(register) {
		return this.bus.WriteBlock(0x00, 2, [(register >> 8) & 0xff, register & 0xff]) >= 0;
	}

	ReadRegister(register) {
		if (!this.SetPointer(register)) {
			return -1;
		}

		return this.bus.ReadByte(0x81);
	}

	WriteRegister(register, value) {
		return this.SetPointer(register) && this.bus.WriteByte(0x01, value) >= 0;
	}

	// A graphics card bus sends a block as it is: like an SMBus block write, it starts with its length.
	WriteBlock(register, data) {
		return this.SetPointer(register) && this.bus.WriteBlock(0x03, data.length + 1, [data.length, ...data]) >= 0;
	}
}

class ENEGPUController {
	constructor(Interface) {
		this.Interface = Interface;

		this.config = {
			deviceName: "",
			deviceProtocolVersion: "",
			deviceLEDCount: 0,
		};

		this.commands = {
			DeviceName: 0x1000,
			ConfigTable: 0x1c00,
			ColorCtlV1: 0x8000,
			EffectCtlV1: 0x8010,
			DirectMode: 0x8020,
			Apply: 0x80a0,
			ColorCtlV2: 0x8100,
			EffectCtlV2: 0x8160,
		};

		// 0x01 applies a change until power off. 0xAA would save it to the controller's flash: never sent here.
		this.applyUntilPowerOff = 0x01;

		// Whole LEDs per block: the block and its length byte stay within the 32 bytes of an SMBus block.
		this.maxBlockData = 30;

		// ENE controller models, with their color registers and where their config table keeps the LED count,
		// as OpenRGB's ENE SMBus controller reads them.
		this.deviceNameDict = {
			"LED-0116"        : { version: "V1", ledCountIndex: 0x02 },
			"DIMM_LED-0102"   : { version: "V1", ledCountIndex: 0x02 },
			"DIMM_LED-0103"   : { version: "V1", ledCountIndex: 0x02 },
			"AUMA0-E8K4-0101" : { version: "V1", ledCountIndex: 0x02 },
			"AUDA0-E6K5-0101" : { version: "V2", ledCountIndex: 0x02 },
			"AUMA0-E6K5-0104" : { version: "V2", ledCountIndex: 0x02 },
			"AUMA0-E6K5-0105" : { version: "V2", ledCountIndex: 0x02 },
			"AUMA0-E6K5-0106" : { version: "V2", ledCountIndex: 0x02 },
			"AUMA0-E6K5-0008" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-0107" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-1107" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-1110" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-1111" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-1113" : { version: "V2", ledCountIndex: 0x03 },
			"AUMA0-E6K5-1114" : { version: "V2", ledCountIndex: 0x03 },
		};
	}

	Bus() {
		return this.Interface.bus;
	}

	IsFixedBus() {
		return this.Interface instanceof ENEInterfaceFixed;
	}

	// OpenRGB's test for ENE controllers: registers 0xA0 to 0xAF read back 0 to 15.
	checkForValidENERegisters(address) {
		if (this.IsFixedBus()) {
			this.Bus().log(
				"Bus Interface must be a \"Free\" Type to use this function! This can only be done inside of the Scan() export."
			);

			return false;
		}

		const registerValues = [];

		for (let i = 0; i < 16; i++) {
			registerValues.push(this.Bus().ReadByte(address, 0xa0 + i));
		}

		this.Bus().log(`Register Values: [${registerValues.join(", ")}]`, { toFile: true });

		const passedChecks = registerValues.every((value, index) => value === index);
		this.Bus().log(`Address: [${address}], Passed Checks: ${passedChecks}.`, { toFile: true });

		return passedChecks;
	}

	TestDeviceModel(address) {
		if (this.IsFixedBus()) {
			this.Bus().log(
				"Bus Interface must be a \"Free\" Type to use this function! This can only be done inside of the Scan() export."
			);

			return false;
		}

		const DeviceModel = this.getDeviceName(address);

		if (DeviceModel in this.deviceNameDict) {
			this.Bus().log(
				`Address: [${address}], Found Valid Device Model: [${DeviceModel}]`,
				{ toFile: true }
			);

			return true;
		}

		this.Bus().log(
			`Address: [${address}], Found Invalid Device Model: [${DeviceModel}]`,
			{ toFile: true }
		);

		return false;
	}

	// During Scan the bus takes the address; afterwards it is fixed.
	getDeviceName(address) {
		const deviceName = [];

		for (let iIdx = 0; iIdx < 16; iIdx++) {
			const register = this.commands.DeviceName + iIdx;
			const character = this.IsFixedBus()
				? this.Interface.ReadRegister(register)
				: this.Interface.ReadRegister(address, register);

			if (character > 0) {
				deviceName.push(character);
			}
		}

		return String.fromCharCode(...deviceName);
	}

	getDeviceConfigTable() {
		const configTable = new Array(64);

		for (let iIdx = 0; iIdx < 64; iIdx++) {
			configTable[iIdx] = this.Interface.ReadRegister(this.commands.ConfigTable + iIdx);
		}

		return configTable;
	}

	getDeviceInformation() {
		this.config.deviceName = this.getDeviceName();

		const deviceModel = this.deviceNameDict[this.config.deviceName];
		this.config.deviceProtocolVersion = deviceModel ? deviceModel.version : "";

		let deviceLEDCount = deviceModel ? this.getDeviceConfigTable()[deviceModel.ledCountIndex] : 0;
		const maxLEDCount = this.getMaxLEDCount();

		if (deviceLEDCount > maxLEDCount || deviceLEDCount < 0) {
			device.log("Device returned out of bounds LED Count.", { toFile: true });
			deviceLEDCount = deviceLEDCount < 0 ? 0 : maxLEDCount;
		}

		this.config.deviceLEDCount = deviceLEDCount;

		device.log("Device Controller Identifier: " + this.config.deviceName, { toFile: true });
		device.log("Device Protocol Version: " + this.config.deviceProtocolVersion, { toFile: true });
		device.log("Device LED Count: " + this.config.deviceLEDCount, { toFile: true });
	}

	// The direct color registers end where the effect color registers begin.
	getMaxLEDCount() {
		if (this.config.deviceProtocolVersion === "V1") {
			return Math.floor((this.commands.EffectCtlV1 - this.commands.ColorCtlV1) / 3);
		}

		if (this.config.deviceProtocolVersion === "V2") {
			return Math.floor((this.commands.EffectCtlV2 - this.commands.ColorCtlV2) / 3);
		}

		return 0;
	}

	setLEDArrays() {
		vLedNames = [];
		vLedPositions = [];

		// LED 1 is the one next to the video outputs: on the left, seen from the side of the case.
		for (let i = 0; i < this.config.deviceLEDCount; i++) {
			vLedNames.push(`LED ${i + 1}`);
			vLedPositions.push([i, 0]);
		}

		device.setControllableLeds(vLedNames, vLedPositions);
		device.setSize([Math.max(this.config.deviceLEDCount, 1), 1]);
	}

	/**
	 * Direct mode on: the controller shows the colors sent by SendRGBData.
	 * Direct mode off: it runs its own effect again.
	 * @returns {boolean} true when both writes went through.
	 */
	SetDirectMode(enabled) {
		const direct = this.Interface.WriteRegister(this.commands.DirectMode, enabled ? 0x01 : 0x00);
		const apply = this.Interface.WriteRegister(this.commands.Apply, this.applyUntilPowerOff);

		return direct && apply;
	}

	/** @returns {boolean} true when every block went through. */
	SendRGBData(RGBData) {
		const colorRegister = this.config.deviceProtocolVersion === "V1" ? this.commands.ColorCtlV1 : this.commands.ColorCtlV2;
		let succeeded = true;

		for (let bytesWritten = 0; bytesWritten < RGBData.length; bytesWritten += this.maxBlockData) {
			const packet = RGBData.slice(bytesWritten, bytesWritten + this.maxBlockData);

			if (!this.Interface.WriteBlock(colorRegister + bytesWritten, packet)) {
				succeeded = false;
			}
		}

		return succeeded;
	}
}

class GPUIdentifier {
	constructor(
		Vendor,
		SubVendor,
		Device,
		SubDevice,
		Address,
		Name,
		Model = ""
	) {
		this.Vendor = Vendor;
		this.SubVendor = SubVendor;
		this.Device = Device;
		this.SubDevice = SubDevice;
		this.Address = Address;
		this.Name = Name;
		this.Model = Model;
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

export function BrandGPUList() {
	return AsusRadeonGPUIDs;
}

const AsusRadeonGPUIDs = [
	new AsusRadeonGPUIdentifier(
		AMD.NAVI31,
		AsusRadeonID.RX7900XTX_TUF_GAMING_OC,
		"Asus TUF Radeon RX 7900 XTX Gaming OC"
	),
];

function hexToRgb(hex) {
	const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);

	if (result === null) {
		return [0, 0, 0];
	}

	return result.slice(1, 4).map((component) => parseInt(component, 16));
}
