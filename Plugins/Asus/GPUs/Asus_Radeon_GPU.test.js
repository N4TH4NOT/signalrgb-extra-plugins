/** The parts of the host's device object that the plugin uses. */
class MockDevice {
	log = jest.fn();
	// Every pixel of the canvas: red 10, green 20, blue 30.
	color = jest.fn(() => [10, 20, 30]);
	setName = jest.fn();
	setSize = jest.fn();
	setControllableLeds = jest.fn();
}

const pluginPath = "./Asus_Radeon_GPU.js";
const Address = 0x67;

/**
 * An ENE controller behind a graphics card bus: a 16-bit register space behind a register pointer.
 * The bus sends a block as it is, so a register is selected with a two byte block, high byte first,
 * and a color block starts with its length.
 */
class SimulatedENEController {
	constructor(name, ledCount, ledCountIndex = 0x03) {
		this.registers = new Map();
		this.pointer = 0;
		this.writes = [];

		[...name].forEach((character, index) => this.registers.set(0x1000 + index, character.charCodeAt(0)));
		this.registers.set(0x1c00 + ledCountIndex, ledCount);
		this.registers.set(0x8020, 0x00);
		this.registers.set(0x8021, 0x01);
	}

	read(register) {
		return this.registers.get(register) ?? 0;
	}

	write(register, value) {
		this.registers.set(register, value);
		this.writes.push([register, value]);
	}

	colorsAt(register, ledCount) {
		return Array.from({ length: ledCount }, (_, led) => [0, 1, 2].map((byte) => this.read(register + led * 3 + byte)));
	}

	// Read byte data: 0xA0 to 0xAF hold the ENE signature, 0x81 reads the selected register.
	ReadByte(command) {
		if (command >= 0xa0 && command <= 0xaf) {
			return command - 0xa0;
		}

		return command === 0x81 ? this.read(this.pointer) : 0;
	}

	// Write byte data: command 0x01 writes the selected register.
	WriteByte(command, value) {
		if (command === 0x01) {
			this.write(this.pointer, value);
		}

		return 0;
	}

	WriteBlock(command, size, data) {
		expect(size).toBe(data.length);
		expect(size).toBeLessThanOrEqual(32);

		if (command === 0x00) {
			expect(size).toBe(2);
			this.pointer = (data[0] << 8) | data[1];
		} else if (command === 0x03) {
			expect(data[0]).toBe(size - 1);
			data.slice(1).forEach((value, index) => this.write(this.pointer + index, value));
		}

		return 0;
	}
}

function MockGPUBus({ controller, amd = true, subVendor = 0x1043, subDevice = 0x0506 }) {
	const ids = {
		IsAMDGpuBus: jest.fn(() => amd),
		IsNvidiaBus: jest.fn(() => !amd),
		IsSystemBus: jest.fn(() => false),
		Vendor: jest.fn(() => (amd ? 0x1002 : 0x10de)),
		SubVendor: jest.fn(() => subVendor),
		Product: jest.fn(() => (amd ? 0x744c : 0x2684)),
		SubDevice: jest.fn(() => subDevice),
		log: jest.fn(),
	};
	const at = (address) => (address === Address ? controller : undefined);

	// FreeAddressBus, as Scan receives it.
	const free = {
		...ids,
		ReadByte: jest.fn((address, register) => at(address)?.ReadByte(register) ?? -1),
		WriteByte: jest.fn((address, register, value) => at(address)?.WriteByte(register, value) ?? -1),
		WriteWord: jest.fn(() => -1),
		WriteBlock: jest.fn((address, register, size, data) => at(address)?.WriteBlock(register, size, data) ?? -1),
	};

	// FixedAddressBus, as the plugin sees it once the address is chosen.
	const fixed = {
		...ids,
		GetAddress: jest.fn(() => Address),
		ReadByte: jest.fn((register) => controller.ReadByte(register)),
		WriteByte: jest.fn((register, value) => controller.WriteByte(register, value)),
		WriteWord: jest.fn(() => -1),
		WriteBlock: jest.fn((register, size, data) => controller.WriteBlock(register, size, data)),
	};

	return { free, fixed };
}

let Plugin;

beforeEach(() => {
	jest.resetModules();

	return import(pluginPath).then((module) => {
		Plugin = module;
		global.device = new MockDevice();
		global.shutdownMode = "Hardware";
		global.shutdownColor = "#000000";
		global.LightingMode = "Canvas";
		global.forcedColor = "#009bde";
	});
});

/** The controller of an Asus TUF RX 7900 XTX, as read on the card. */
const LEDCount = 4;
const cardController = () => new SimulatedENEController("AUMA0-E6K5-0107", LEDCount);

/** Initializes the plugin on an Asus TUF RX 7900 XTX. */
function initializedCard(controller = cardController()) {
	const { fixed } = MockGPUBus({ controller });
	global.bus = fixed;
	Plugin.Initialize();

	return { controller, fixed };
}

describe("Asus Radeon GPU", () => {
	test("Scan finds the ENE controller of an Asus TUF RX 7900 XTX", () => {
		const controller = cardController();
		const { free } = MockGPUBus({ controller });

		expect(Plugin.Scan(free)).toEqual([Address]);
		expect(controller.writes).toEqual([]);
		expect(free.WriteByte).not.toHaveBeenCalled();
		expect(free.WriteWord).not.toHaveBeenCalled();
	});

	test.each([
		["an Nvidia card", { amd: false }],
		["another Asus Radeon card", { subDevice: 0x1234 }],
		["another brand of card", { subVendor: 0x1849 }],
	])("Scan leaves %s alone", (_, busOptions) => {
		const controller = cardController();
		const { free } = MockGPUBus({ controller, ...busOptions });

		expect(Plugin.Scan(free)).toEqual([]);
		expect(free.ReadByte).not.toHaveBeenCalled();
		expect(free.WriteBlock).not.toHaveBeenCalled();
		expect(free.WriteByte).not.toHaveBeenCalled();
	});

	test("Scan writes nothing to a chip without the ENE signature", () => {
		const controller = cardController();
		controller.ReadByte = jest.fn(() => 0x00);

		const { free } = MockGPUBus({ controller });

		expect(Plugin.Scan(free)).toEqual([]);
		expect(free.WriteBlock).not.toHaveBeenCalled();
		expect(free.WriteByte).not.toHaveBeenCalled();
		expect(free.WriteWord).not.toHaveBeenCalled();
	});

	test("Scan skips an ENE controller whose model it does not know", () => {
		const controller = new SimulatedENEController("AUMA0-E9Z9-9999", 22);
		const { free } = MockGPUBus({ controller });

		expect(Plugin.Scan(free)).toEqual([]);
		expect(controller.writes).toEqual([]);
	});

	test("Initialize names the card, reads its LEDs and takes direct control without saving", () => {
		const { controller, fixed } = initializedCard();

		expect(global.device.setName).toHaveBeenCalledWith("Asus TUF Radeon RX 7900 XTX Gaming OC");
		expect(global.device.setControllableLeds.mock.calls[0][0]).toHaveLength(LEDCount);
		expect(global.device.setSize).toHaveBeenCalledWith([LEDCount, 1]);
		expect(controller.read(0x8020)).toBe(0x01);
		expect(controller.writes).toContainEqual([0x80a0, 0x01]);
		expect(controller.writes).not.toContainEqual([0x80a0, 0xaa]);
		expect(fixed.WriteWord).not.toHaveBeenCalled();
	});

	test("LED 1, next to the video outputs, shows the left of the canvas", () => {
		const { controller } = initializedCard();
		global.device.color.mockImplementation((x) => [x, 0, 0]);

		Plugin.Render();

		expect(controller.colorsAt(0x8100, LEDCount)).toEqual([[0, 0, 0], [1, 0, 0], [2, 0, 0], [3, 0, 0]]);
	});

	test.each([
		["the card's 4 LEDs", 4],
		["22 LEDs, in three blocks", 22],
	])("Render writes %s as Red, Blue, Green, then only when a color changes", (_, count) => {
		const { controller } = initializedCard(new SimulatedENEController("AUMA0-E6K5-0107", count));

		Plugin.Render();
		expect(controller.colorsAt(0x8100, count)).toEqual(Array(count).fill([10, 30, 20]));

		const writes = controller.writes.length;

		Plugin.Render();
		expect(controller.writes.length).toBe(writes);

		global.device.color.mockImplementation(() => [1, 2, 3]);
		Plugin.Render();
		expect(controller.colorsAt(0x8100, count)).toEqual(Array(count).fill([1, 3, 2]));
	});

	test("A frame that did not go through is sent again with the next one", () => {
		const { controller, fixed } = initializedCard();
		fixed.WriteBlock.mockImplementationOnce(() => -1);

		Plugin.Render();
		expect(controller.read(0x8100)).toBe(0);

		Plugin.Render();
		expect(controller.colorsAt(0x8100, LEDCount)).toEqual(Array(LEDCount).fill([10, 30, 20]));
	});

	test("Initialize again sends the whole frame again", () => {
		const { controller } = initializedCard();
		Plugin.Render();

		Plugin.Initialize();
		controller.registers.set(0x8100, 0);
		Plugin.Render();

		expect(controller.read(0x8100)).toBe(10);
	});

	test("Forced lighting mode shows the forced color on every LED", () => {
		const { controller } = initializedCard();
		global.LightingMode = "Forced";
		global.forcedColor = "#102030";

		Plugin.Render();

		expect(controller.colorsAt(0x8100, LEDCount)).toEqual(Array(LEDCount).fill([0x10, 0x30, 0x20]));
		expect(global.device.color).not.toHaveBeenCalled();
	});

	test("BrandGPUList gives the host the card's PCI IDs and controller address", () => {
		expect(Plugin.BrandGPUList()).toEqual([
			{
				Name: "Asus TUF Radeon RX 7900 XTX Gaming OC",
				Vendor: 0x1002,
				Device: 0x744c,
				SubVendor: 0x1043,
				SubDevice: 0x0506,
				Address: 0x67,
				Model: "",
			},
		]);
	});

	test("A first generation controller gets its colors at 0x8000", () => {
		const { controller } = initializedCard(new SimulatedENEController("AUMA0-E8K4-0101", 5, 0x02));

		Plugin.Render();

		expect(global.device.setSize).toHaveBeenCalledWith([5, 1]);
		expect(controller.colorsAt(0x8000, 5)).toEqual(Array(5).fill([10, 30, 20]));
		expect(controller.read(0x8100)).toBe(0);
	});

	test("An LED count beyond the color registers is cut to what they hold", () => {
		initializedCard(new SimulatedENEController("AUMA0-E6K5-1110", 40));

		expect(global.device.setSize).toHaveBeenCalledWith([32, 1]);
		expect(global.device.log).toHaveBeenCalledWith("Device returned out of bounds LED Count.", { toFile: true });
	});

	test("A controller without LEDs keeps its own lighting", () => {
		const { controller } = initializedCard(new SimulatedENEController("AUMA0-E6K5-1110", 0));

		expect(global.device.setSize).toHaveBeenCalledWith([1, 1]);
		expect(controller.writes).toEqual([]);
	});

	test("RestoreHardwareMode hands the lighting back to the controller", () => {
		const { controller } = initializedCard();

		Plugin.RestoreHardwareMode();

		expect(controller.read(0x8020)).toBe(0x00);
		expect(controller.writes.slice(-2)).toEqual([[0x8020, 0x00], [0x80a0, 0x01]]);
		expect(controller.writes).not.toContainEqual([0x80a0, 0xaa]);
	});

	test("RestoreHardwareMode does not depend on the Shutdown Mode", () => {
		const { controller } = initializedCard();
		global.shutdownMode = "SignalRGB";

		Plugin.RestoreHardwareMode();

		expect(controller.read(0x8020)).toBe(0x00);
	});

	test("RestoreHardwareMode logs when the controller does not answer", () => {
		const { fixed } = initializedCard();
		fixed.WriteByte.mockImplementation(() => -1);

		expect(() => Plugin.RestoreHardwareMode()).not.toThrow();
		expect(global.device.log).toHaveBeenCalledWith("Could not hand the lighting back to the controller.", { toFile: true });
	});

	test("Shutdown shows the shutdown color the user chose", () => {
		const { controller } = initializedCard();
		Plugin.Render();
		global.shutdownMode = "SignalRGB";
		global.shutdownColor = "#ff0000";

		Plugin.Shutdown(false);

		expect(controller.read(0x8020)).toBe(0x01);
		expect(controller.colorsAt(0x8100, LEDCount)).toEqual(Array(LEDCount).fill([0xff, 0x00, 0x00]));
	});

	test("Shutdown hands the lighting back to the controller in Hardware mode", () => {
		const { controller } = initializedCard();
		Plugin.Render();

		Plugin.Shutdown(false);

		expect(controller.read(0x8020)).toBe(0x00);
		expect(controller.writes).not.toContainEqual([0x80a0, 0xaa]);
	});

	test("Shutdown goes dark when the system suspends", () => {
		const { controller } = initializedCard();
		Plugin.Render();

		Plugin.Shutdown(true);

		expect(controller.read(0x8020)).toBe(0x01);
		expect(controller.colorsAt(0x8100, LEDCount)).toEqual(Array(LEDCount).fill([0, 0, 0]));
	});
});
