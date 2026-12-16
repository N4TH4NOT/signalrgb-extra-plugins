"""Tests for check_oem_i2c.py, on VBIOS images built with the offsets of atombios.h and atomfirmware.h."""

import struct
import unittest

import check_oem_i2c as tool

HEADER = 0x100
MASTER = 0x200
TABLE = 0x300


def vbios(index, table):
    """A VBIOS image whose master data table points entry `index` at `table`."""
    image = bytearray(0x1000)
    struct.pack_into("<H", image, 0x48, HEADER)
    image[HEADER + 4:HEADER + 8] = b"ATOM"
    struct.pack_into("<H", image, HEADER + 32, MASTER)
    if table is not None:
        struct.pack_into("<H", image, MASTER + 4 + 2 * index, TABLE)
        image[TABLE:TABLE + len(table)] = table
    return bytes(image)


def firmware_info(minor, feature=0x02, gpio=0x97, address=0xCE):
    table = bytearray(72)
    struct.pack_into("<HBB", table, 0, len(table), 3, minor)
    table[48:51] = bytes([feature, gpio, address])
    return bytes(table)


def gpio_i2c_info(entries, count=None):
    """GPIO_I2C_Info with (clock mask register, bus id) entries of 27 bytes each."""
    count = len(entries) if count is None else count
    table = bytearray(4 + 27 * len(entries))
    struct.pack_into("<HBB", table, 0, 4 + 27 * count, 1, 1)
    for i, (register, bus_id) in enumerate(entries):
        struct.pack_into("<H", table, 4 + 27 * i, register)
        table[4 + 27 * i + 16] = bus_id
    return bytes(table)


class ClassifyTest(unittest.TestCase):
    def test_families_follow_linux_6_12(self):
        common, both, polaris = [tool.COMMON], [tool.COMMON, tool.VEGA], [tool.POLARIS]
        cases = [
            # family, external revision, PCI device, display engine, patches
            (145, 0x01, 0x744C, "DCN 3.2", common),  # Navi 31
            (145, 0x10, 0x7480, "DCN 3.2.1", common),  # Navi 33
            (145, 0x20, 0x747E, "DCN 3.2", common),  # Navi 32
            (152, 0x40, 0x7590, "DCN 4.0.1", common),  # Navi 44
            (152, 0x50, 0x7550, "DCN 4.0.1", common),  # Navi 48
            (143, 0x01, 0x731F, "DCN 2.0", common),  # Navi 10
            (143, 0x28, 0x73BF, "DCN 3.0", common),  # Navi 21
            (143, 0x32, 0x73DF, "DCN 3.0", common),  # Navi 22
            (143, 0x3C, 0x73FF, "DCN 3.0.2", common),  # Navi 23
            (143, 0x46, 0x743F, "DCN 3.0.3", common),  # Navi 24
            (143, 0x82, 0x13FE, "DCN 2.0.1", None),  # Cyan Skillfish
            (141, 0x01, 0x687F, "DCE 12.0", both),  # Vega 10
            (141, 0x14, 0x69AF, "DCE 12.0", both),  # Vega 12
            (141, 0x28, 0x66AF, "DCE 12.1", both),  # Vega 20
            (130, 0x50, 0x67DF, "DCE 11.2", polaris),  # Polaris 10
            (130, 0x5A, 0x67EF, "DCE 11.2", polaris),  # Polaris 11
            (130, 0x64, 0x699F, "DCE 11.2", polaris),  # Polaris 12
            (130, 0x6E, 0x694C, "DCE 11.22", None),  # Vega M
            (130, 0x14, 0x6939, "DCE 10", None),  # Tonga
            (130, 0x3C, 0x7300, "DCE 10", None),  # Fiji
            (120, 0x00, 0x67B0, "DCE 8", None),  # Hawaii
            (999, 0x00, 0x0000, None, None),
        ]
        for family, rev, device, display, patches in cases:
            with self.subTest(family=family, rev=rev, device=hex(device)):
                engine = tool.classify(family, rev, device)
                self.assertEqual(engine.display, display)
                self.assertEqual(engine.patches, patches)

    def test_vbios_format(self):
        self.assertFalse(tool.classify(130, 0x50, 0x67DF).atomfirmware)
        self.assertTrue(tool.classify(141, 0x01, 0x687F).atomfirmware)
        self.assertTrue(tool.classify(145, 0x01, 0x744C).atomfirmware)


class AtomfirmwareTest(unittest.TestCase):
    def test_declared(self):
        found = tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, firmware_info(4)))
        self.assertTrue(found.declared)
        self.assertEqual(found.revision, (3, 4))
        self.assertIn("GPIO 0x97", found.detail)
        self.assertIn("device 0x67 (8-bit 0xce)", found.detail)

    def test_every_v3_revision(self):
        for minor in range(1, 6):
            with self.subTest(minor=minor):
                self.assertTrue(tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, firmware_info(minor))).declared)

    def test_not_declared(self):
        found = tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, firmware_info(4, feature=0)))
        self.assertFalse(found.declared)

    def test_older_table(self):
        table = bytearray(firmware_info(4))
        table[2:4] = bytes([2, 2])
        found = tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, bytes(table)))
        self.assertFalse(found.declared)
        self.assertIn("no OEM bus field", found.detail)

    def test_no_table(self):
        self.assertFalse(tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, None)).declared)

    def test_v3_1_needs_the_vega_patch(self):
        found = tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, firmware_info(1)))
        navi = tool.classify(143, 0x28, 0x73BF)
        vega = tool.classify(141, 0x01, 0x687F)
        self.assertEqual(tool.patches_for(navi, found), [tool.COMMON, tool.VEGA])
        self.assertEqual(tool.patches_for(vega, found), [tool.COMMON, tool.VEGA])
        later = tool.oem_bus_atomfirmware(vbios(tool.FIRMWARE_INFO, firmware_info(4)))
        self.assertEqual(tool.patches_for(navi, later), [tool.COMMON])


class AtombiosTest(unittest.TestCase):
    def test_declared(self):
        table = gpio_i2c_info([(0x1F30, 0x90), (0x0000, 0x97), (0x1F40, 0x97)])
        found = tool.oem_bus_atombios(vbios(tool.GPIO_I2C_INFO, table))
        self.assertTrue(found.declared)
        self.assertIn("entry 2", found.detail)

    def test_entry_without_registers(self):
        table = gpio_i2c_info([(0x1F30, 0x90), (0x0000, 0x97)])
        self.assertFalse(tool.oem_bus_atombios(vbios(tool.GPIO_I2C_INFO, table)).declared)

    def test_only_the_first_16_entries(self):
        entries = [(0x1F30, 0x90)] * 16 + [(0x1F40, 0x97)]
        table = gpio_i2c_info(entries)
        self.assertFalse(tool.oem_bus_atombios(vbios(tool.GPIO_I2C_INFO, table)).declared)

    def test_table_size_limits_the_entries(self):
        table = gpio_i2c_info([(0x1F30, 0x90), (0x1F40, 0x97)], count=1)
        self.assertFalse(tool.oem_bus_atombios(vbios(tool.GPIO_I2C_INFO, table)).declared)

    def test_no_table(self):
        self.assertFalse(tool.oem_bus_atombios(vbios(tool.GPIO_I2C_INFO, None)).declared)


class BrokenVbiosTest(unittest.TestCase):
    def test_no_signature(self):
        image = bytearray(vbios(tool.FIRMWARE_INFO, firmware_info(4)))
        image[HEADER + 4:HEADER + 8] = b"XXXX"
        with self.assertRaises(tool.VbiosError):
            tool.oem_bus_atomfirmware(bytes(image))

    def test_header_outside_the_image(self):
        image = bytearray(0x100)
        struct.pack_into("<H", image, 0x48, 0xFFF0)
        with self.assertRaises(tool.VbiosError):
            tool.oem_bus_atomfirmware(bytes(image))

    def test_table_outside_the_image(self):
        image = bytearray(vbios(tool.FIRMWARE_INFO, firmware_info(4)))
        struct.pack_into("<H", image, MASTER + 4 + 2 * tool.FIRMWARE_INFO, 0xFFF0)
        with self.assertRaises(tool.VbiosError):
            tool.oem_bus_atomfirmware(bytes(image))

    def test_too_short(self):
        with self.assertRaises(tool.VbiosError):
            tool.oem_bus_atombios(b"\0" * 16)


class KernelSeriesTest(unittest.TestCase):
    def test_release_strings(self):
        self.assertEqual(tool.kernel_series("6.12.118+deb13-amd64"), (6, 12))
        self.assertEqual(tool.kernel_series("7.3.4+bpo-amd64"), (7, 3))
        self.assertEqual(tool.kernel_series("unknown"), (0, 0))


if __name__ == "__main__":
    unittest.main()
