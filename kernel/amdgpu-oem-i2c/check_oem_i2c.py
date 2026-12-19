#!/usr/bin/env python3
"""Check whether your AMD graphics cards have an OEM I2C bus, and which patch exposes it on Linux 6.12.

Run it as yourself: it needs no root. For each card that the amdgpu driver runs, it reads:

- the GPU family and chip revision, with the amdgpu INFO ioctl on the card's render node;
- the VBIOS, with the same ioctl, for the OEM bus declaration;
- /sys/bus/i2c/devices, for an OEM bus that the running kernel already exposes.

It picks the display engine the way Linux 6.12 does in resource_parse_asic_id()
(drivers/gpu/drm/amd/display/dc/core/dc_resource.c), and reads the VBIOS tables the way
bios_parser2.c (Vega and later) and amdgpu_atombios.c (Polaris) do.
"""

import ctypes
import fcntl
import os
import platform
import re
import struct
import sys
from dataclasses import dataclass
from typing import List, Optional, Tuple

COMMON = "common.patch"
VEGA = "vega.patch"
POLARIS = "polaris.patch"

# include/uapi/drm/amdgpu_drm.h
DRM_IOCTL_AMDGPU_INFO = 0x40206445  # DRM_IOW, struct drm_amdgpu_info (32 bytes)
AMDGPU_INFO_DEV_INFO = 0x16
AMDGPU_INFO_VBIOS = 0x1B
AMDGPU_INFO_VBIOS_SIZE = 0x1
AMDGPU_INFO_VBIOS_IMAGE = 0x2
AMDGPU_IDS_FLAGS_FUSION = 0x1  # integrated GPU
DEV_INFO_SIZE = 440  # sizeof(struct drm_amdgpu_info_device)
DEV_INFO_IDS_FLAGS = 136  # offsetof(struct drm_amdgpu_info_device, ids_flags)

# drivers/gpu/drm/amd/display/include/dal_asic_id.h
FAMILY_SI = 110
FAMILY_CI = 120
FAMILY_VI = 130
FAMILY_AI = 141
FAMILY_NV = 143
FAMILY_GC_11_0_0 = 145
FAMILY_GC_12_0_0 = 152
CYAN_SKILLFISH = {0x13FE, 0x143F, 0x13F9, 0x13FA, 0x13FB, 0x13FC, 0x13DB}

# Data table indexes in the VBIOS master data table (atombios.h, atomfirmware.h).
FIRMWARE_INFO = 4
GPIO_I2C_INFO = 10
GPIO_I2C_ENTRY_SIZE = 27  # sizeof(ATOM_GPIO_I2C_ASSIGMENT)
MAX_I2C_BUS = 16  # AMDGPU_MAX_I2C_BUS
POLARIS_OEM_BUS_ID = 0x97

# The names the driver gives the OEM bus: Linux 6.15 and later, or 6.12 with these patches.
# On Polaris booted with amdgpu.dc=0, the older display code registers every VBIOS bus, 0x97 included.
OEM_BUS_NAMES = {
    "AMDGPU DM i2c OEM bus",
    "AMDGPU i2c bit bus OEM 0x97",
    "AMDGPU i2c hw bus OEM 0x97",
    "AMDGPU i2c bit bus 0x97",
    "AMDGPU i2c hw bus 0x97",
}


@dataclass
class Engine:
    display: Optional[str]  # the display engine Linux 6.12 picks
    chips: str
    patches: Optional[List[str]]  # None: Linux has no OEM bus code for this family
    atomfirmware: bool = True  # VBIOS format: atomfirmware (Vega and later), else atombios


def classify(family: int, rev: int, device_id: int) -> Engine:
    """Return the display engine of a discrete GPU, and the patches that expose its OEM bus."""
    if family == FAMILY_SI:
        return Engine("DCE 6", "Southern Islands (Radeon HD 7000)", None, False)
    if family == FAMILY_CI:
        return Engine("DCE 8", "Sea Islands (Radeon R7/R9 200, R9 390)", None, False)
    if family == FAMILY_VI:
        if 20 <= rev < 40:
            return Engine("DCE 10", "Tonga (Radeon R9 285, R9 380)", None, False)
        if 60 <= rev < 80:
            return Engine("DCE 10", "Fiji (Radeon R9 Fury, R9 Nano)", None, False)
        if 80 <= rev < 110:
            return Engine("DCE 11.2", "Polaris (Radeon RX 400, RX 500)", [POLARIS], False)
        if rev >= 110:
            return Engine("DCE 11.22", "Vega M", None, False)
        return Engine(None, "Volcanic Islands GPU without a display engine", None, False)
    if family == FAMILY_AI:
        if 40 <= rev < 0xFF:
            return Engine("DCE 12.1", "Vega 20 (Radeon VII)", [COMMON, VEGA])
        return Engine("DCE 12.0", "Vega 10, Vega 12 (Radeon RX Vega)", [COMMON, VEGA])
    if family == FAMILY_NV:
        if device_id in CYAN_SKILLFISH:
            return Engine("DCN 2.0.1", "Cyan Skillfish", None)
        if 40 <= rev < 60:
            return Engine("DCN 3.0", "Navi 21, Navi 22 (Radeon RX 6700 to RX 6950)", [COMMON])
        if 60 <= rev < 70:
            return Engine("DCN 3.0.2", "Navi 23 (Radeon RX 6600)", [COMMON])
        if 70 <= rev < 0xFF:
            return Engine("DCN 3.0.3", "Navi 24 (Radeon RX 6400, RX 6500)", [COMMON])
        return Engine("DCN 2.0", "Navi 10, 12, 14 (Radeon RX 5000)", [COMMON])
    if family == FAMILY_GC_11_0_0:
        if 0x10 <= rev < 0x20:
            return Engine("DCN 3.2.1", "Navi 33 (Radeon RX 7600)", [COMMON])
        if rev >= 0x20:
            return Engine("DCN 3.2", "Navi 32 (Radeon RX 7700, RX 7800)", [COMMON])
        return Engine("DCN 3.2", "Navi 31 (Radeon RX 7900)", [COMMON])
    if family == FAMILY_GC_12_0_0:
        if 0x40 <= rev < 0x50:
            return Engine("DCN 4.0.1", "Navi 44 (Radeon RX 9060)", [COMMON])
        if 0x50 <= rev < 0xFF:
            return Engine("DCN 4.0.1", "Navi 48 (Radeon RX 9070)", [COMMON])
    return Engine(None, f"unknown GPU (family {family}, revision 0x{rev:02x})", None)


class VbiosError(Exception):
    pass


def _u8(image: bytes, offset: int) -> int:
    if not 0 <= offset < len(image):
        raise VbiosError(f"offset 0x{offset:x} is outside the {len(image)}-byte VBIOS")
    return image[offset]


def _u16(image: bytes, offset: int) -> int:
    if not 0 <= offset <= len(image) - 2:
        raise VbiosError(f"offset 0x{offset:x} is outside the {len(image)}-byte VBIOS")
    return struct.unpack_from("<H", image, offset)[0]


def data_table(image: bytes, index: int) -> int:
    """Return the offset of a VBIOS data table, or 0 when the VBIOS has none.

    Both VBIOS formats keep the ROM header offset at 0x48, the "ATOM" signature 4 bytes into
    the header, and the master data table offset 32 bytes into it.
    """
    header = _u16(image, 0x48)
    if bytes(image[header + 4:header + 8]) != b"ATOM":
        raise VbiosError("no ATOM signature: this is not an AMD VBIOS")
    master = _u16(image, header + 32)
    return _u16(image, master + 4 + 2 * index)


@dataclass
class Declaration:
    declared: bool
    detail: str
    revision: Optional[Tuple[int, int]] = None  # firmware info table revision


def oem_bus_atomfirmware(image: bytes) -> Declaration:
    """Vega and later: firmware info v3.1 to v3.5 declares the OEM bus with board_i2c_feature_id 2."""
    table = data_table(image, FIRMWARE_INFO)
    if not table:
        return Declaration(False, "the VBIOS has no firmware info table")
    revision = (_u8(image, table + 2), _u8(image, table + 3))
    name = f"firmware info v{revision[0]}.{revision[1]}"
    if revision[0] != 3 or not 1 <= revision[1] <= 5:
        return Declaration(False, f"{name} has no OEM bus field", revision)
    feature, gpio, address = (_u8(image, table + 48 + i) for i in range(3))
    if feature != 0x02:
        return Declaration(False, f"{name}, board_i2c_feature_id 0x{feature:02x}", revision)
    return Declaration(
        True,
        f"{name}, GPIO 0x{gpio:02x}, device 0x{address >> 1:02x} (8-bit 0x{address:02x})",
        revision,
    )


def oem_bus_atombios(image: bytes) -> Declaration:
    """Polaris: the OEM bus is the GPIO_I2C_Info entry with bus id 0x97."""
    table = data_table(image, GPIO_I2C_INFO)
    if not table:
        return Declaration(False, "the VBIOS has no GPIO_I2C_Info table")
    size = _u16(image, table)
    count = min(max(size - 4, 0) // GPIO_I2C_ENTRY_SIZE, MAX_I2C_BUS)
    for i in range(count):
        entry = table + 4 + GPIO_I2C_ENTRY_SIZE * i
        if _u16(image, entry) and _u8(image, entry + 16) == POLARIS_OEM_BUS_ID:
            return Declaration(True, f"GPIO_I2C_Info entry {i}, bus id 0x{POLARIS_OEM_BUS_ID:02x}")
    return Declaration(False, f"no bus with id 0x{POLARIS_OEM_BUS_ID:02x} in GPIO_I2C_Info")


def patches_for(engine: Engine, declaration: Declaration) -> List[str]:
    patches = list(engine.patches or [])
    # vega.patch also teaches Linux 6.12 to read the OEM bus from firmware info v3.1.
    if COMMON in patches and declaration.revision == (3, 1) and VEGA not in patches:
        patches.append(VEGA)
    return patches


def kernel_series(release: str) -> Tuple[int, int]:
    match = re.match(r"(\d+)\.(\d+)", release)
    return (int(match.group(1)), int(match.group(2))) if match else (0, 0)


def amdgpu_info(fd: int, query: int, size: int, request: bytes = b"") -> bytes:
    out = ctypes.create_string_buffer(size)
    arg = struct.pack("<QII", ctypes.addressof(out), size, query) + request.ljust(16, b"\0")
    fcntl.ioctl(fd, DRM_IOCTL_AMDGPU_INFO, arg)
    return out.raw


def read_vbios(fd: int) -> bytes:
    size_raw = amdgpu_info(fd, AMDGPU_INFO_VBIOS, 4, struct.pack("<II", AMDGPU_INFO_VBIOS_SIZE, 0))
    (size,) = struct.unpack("<I", size_raw)
    return amdgpu_info(fd, AMDGPU_INFO_VBIOS, size, struct.pack("<II", AMDGPU_INFO_VBIOS_IMAGE, 0))


def _sysfs_hex(device: str, name: str) -> int:
    with open(os.path.join(device, name)) as file:
        return int(file.read().strip(), 16)


@dataclass
class Card:
    slot: str
    render: str
    ids: str


def amdgpu_cards() -> List[Card]:
    cards = []
    for entry in sorted(os.listdir("/sys/class/drm")):
        if not re.fullmatch(r"renderD\d+", entry):
            continue
        device = os.path.realpath(f"/sys/class/drm/{entry}/device")
        if os.path.basename(os.path.realpath(os.path.join(device, "driver"))) != "amdgpu":
            continue
        ids = "{:04x}:{:04x}, subsystem {:04x}:{:04x}".format(
            *(_sysfs_hex(device, n) for n in ("vendor", "device", "subsystem_vendor", "subsystem_device"))
        )
        cards.append(Card(os.path.basename(device), f"/dev/dri/{entry}", ids))
    return cards


def has_display_outputs(slot: str) -> bool:
    for entry in os.listdir("/sys/class/drm"):
        if re.fullmatch(r"card\d+-.+", entry) and f"/{slot}/" in os.path.realpath(f"/sys/class/drm/{entry}"):
            return True
    return False


def exposed_oem_buses(slot: str) -> List[str]:
    buses = []
    base = "/sys/bus/i2c/devices"
    for entry in sorted(os.listdir(base)):
        path = os.path.join(base, entry)
        try:
            with open(os.path.join(path, "name")) as file:
                name = file.read().strip()
        except OSError:
            continue
        if name in OEM_BUS_NAMES and f"/{slot}/" in os.path.realpath(path):
            buses.append(f"/dev/{entry} ({name})")
    return buses


def check_card(card: Card, series: Tuple[int, int]) -> List[str]:
    lines = [f"{card.slot}  AMD {card.ids}"]
    try:
        fd = os.open(card.render, os.O_RDWR | os.O_CLOEXEC)
    except OSError as error:
        return lines + [f"  Cannot open {card.render}: {error.strerror}. Join the 'render' group, or run as root."]
    try:
        raw = amdgpu_info(fd, AMDGPU_INFO_DEV_INFO, DEV_INFO_SIZE)
        device_id, _chip_rev, external_rev, _pci_rev, family = struct.unpack_from("<5I", raw, 0)
        (ids_flags,) = struct.unpack_from("<Q", raw, DEV_INFO_IDS_FLAGS)
        if ids_flags & AMDGPU_IDS_FLAGS_FUSION:
            return lines + ["  Integrated GPU: skipped. The OEM bus is for the lighting of graphics cards."]
        if not has_display_outputs(card.slot):
            return lines + ["  No display outputs: skipped."]
        engine = classify(family, external_rev, device_id)
        lines.append(f"  GPU:      {engine.chips}" + (f", display engine {engine.display}" if engine.display else ""))
        if engine.patches is None:
            return lines + ["  Linux has no OEM bus code for this GPU family: no patch here applies."]
        try:
            image = read_vbios(fd)
            declaration = (oem_bus_atomfirmware if engine.atomfirmware else oem_bus_atombios)(image)
        except (OSError, VbiosError) as error:
            return lines + [f"  VBIOS:    cannot read it: {error}"]
    finally:
        os.close(fd)

    lines.append(f"  VBIOS:    {'declares the OEM bus' if declaration.declared else 'no OEM bus'}: {declaration.detail}")
    if not declaration.declared:
        return lines + ["  Nothing to do: no kernel can expose a bus that the VBIOS does not declare."]
    buses = exposed_oem_buses(card.slot)
    if buses:
        return lines + [f"  OEM bus:  {', '.join(buses)}. Nothing to do."]
    if series >= (6, 15):
        return lines + ["  OEM bus:  missing, although this kernel has OEM bus support. Look for 'OEM' in dmesg."]
    lines.append("  OEM bus:  not exposed by the running kernel.")
    if series != (6, 12):
        return lines + ["  The patches here are for Linux 6.12. Linux 6.15 and later need none."]
    return lines + ["  Apply:    " + ", then ".join(f"linux-6.12/{patch}" for patch in patches_for(engine, declaration))]


def main() -> int:
    release = platform.release()
    series = kernel_series(release)
    if series >= (6, 15):
        print(f"Linux {release}: OEM bus support is built in (Linux 6.15 and later).")
    elif series == (6, 12):
        print(f"Linux {release}: exposes the OEM bus only with the patches in linux-6.12/.")
    else:
        print(f"Linux {release}: no OEM bus support. The patches here are for Linux 6.12 only.")

    cards = amdgpu_cards()
    if not cards:
        print("No GPU run by the amdgpu driver.")
        return 1
    for card in cards:
        print()
        print("\n".join(check_card(card, series)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
