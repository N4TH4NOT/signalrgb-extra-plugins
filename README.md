# SignalRGB extra plugins

Unofficial plugins and patches in the [SignalRGB](https://signalrgb.com) plugin format, and Linux kernel
patches that let them reach the lighting of AMD graphics cards.
They are not made, reviewed or endorsed by WhirlwindFX (SignalRGB), ASUS or AMD.

## Asus TUF Radeon RX 7900 XTX

`Plugins/Asus/GPUs/Asus_Radeon_GPU.js` drives the lighting of the Asus TUF Gaming Radeon RX 7900 XTX
(PCI `1002:744c`, subsystem `1043:0506`). The card has an ENE lighting controller at SMBus address `0x67`.

- **Detection.** `Scan` only looks at AMD GPU buses of a card from its list. It checks the ENE signature
  with reads before it writes anything, and keeps only the controllers whose registers it knows.
- **Colors.** The plugin writes the colors in direct mode, one block of up to 10 LEDs at a time.
- **Nothing saved.** The plugin never writes to the controller's flash. When the host stops, the card can go
  back to the effect saved in it.
- **SignalRGB checks.** The plugin passes the checks of the SignalRGB plugin repository: its ESLint rules, its
  plugin validator, its duplicate GPU check, and its Jest setup, which runs the plugin's tests.
- **LEDs.** The card has 4 LEDs in a row. LED 1 is next to the video outputs.
- **Status.** Tested on the card under Linux: colors, order of the LEDs, and return to the card's own effect.
  Not tested with SignalRGB on Windows.

### With SignalRGB on Windows

Copy `Asus_Radeon_GPU.js` into SignalRGB's plugin folder, `Documents\WhirlwindFX\Plugins`, then restart SignalRGB.
Close Armoury Crate first: its `LightingService.exe` also drives the card.

### On Linux

The controller sits on the amdgpu "OEM" I2C bus. Linux exposes that bus from kernel 6.15, and only when the
card's VBIOS declares it, as this card's VBIOS does. For Linux 6.12, the kernel of Debian 13,
[`kernel/amdgpu-oem-i2c`](kernel/amdgpu-oem-i2c) has patches that add the bus, for this card and other Radeon
families, with a script that tells which patches a card needs. The host needs the `i2c-dev` module and
read-write access to the bus's `/dev/i2c-*` node.

## RestoreHardwareMode

`RestoreHardwareMode()` is an optional plugin export. A host calls it when it stops controlling a device:
the device goes back to its own lighting, run by its firmware. SignalRGB does not call it.

The Radeon plugin has it. The patches in `patches/` add it to two plugins of the
[SignalRGB plugin repository](https://gitlab.com/signalrgb/signal-plugins):

| Patch | Plugin it changes | Branches | Hardware lighting |
|---|---|---|---|
| `Asus_Ampere_Lovelace_GPU.patch` | `Plugins/Asus/GPUs/Asus_Ampere_Lovelace_GPU.js` | `beta`, `master` | rainbow effect |
| `ASUS_Legacy_GPU.patch` | `Plugins/Asus/GPUs/ASUS_Legacy_GPU.js` | `beta`, `master` | color cycle effect |

The patches only add a function. It sends the commands the plugin already uses to give the card its own
lighting back, and saves nothing to the card.

### Compatibility

`patches/manifest.toml` lists each patch with the repository and the branches it applies to.
A host applies a patch only to plugins from that repository and one of those branches:

```toml
[[patch]]
file = "ASUS_Legacy_GPU.patch"
description = "Adds RestoreHardwareMode() to the ASUS legacy GPU plugin"
repository = "https://gitlab.com/signalrgb/signal-plugins.git"
branches = ["beta", "master"]
```

To apply a patch by hand, run this in a clone of the SignalRGB plugin repository:

```sh
git apply /path/to/patches/ASUS_Legacy_GPU.patch
```

## Tests

```sh
npm ci --ignore-scripts
npm test
python3 scripts/check_patches.py                        # plugin patches, against the branches of the manifest
python3 -m unittest discover -s kernel/amdgpu-oem-i2c   # the card check script
python3 scripts/check_kernel_patches.py                 # kernel patches, against the latest Linux 6.12
```

GitHub Actions runs them every week, because the patched plugins and Linux 6.12 keep changing upstream.

## Where the code comes from

The Radeon plugin is built like SignalRGB's own plugins, so that SignalRGB loads it as one of them:

- its exports, parameters, card list and shutdown follow SignalRGB's Asus Ampere/Lovelace GPU plugin, which
  drives the same kind of ENE controller through a graphics card bus, and sends its commands the same way;
- its ENE controller code follows SignalRGB's ENE RAM plugin.

The ENE controller models and their register layout come from OpenRGB.

A patch holds no copy of the plugin it changes, only the new function and the two unchanged lines that tell
`git apply` where it goes: the blank line before it and the first line of the function that follows it.

The kernel patches are backports of Linux commits by AMD, listed in
[`kernel/amdgpu-oem-i2c`](kernel/amdgpu-oem-i2c#credits-and-license).

## License

[MIT](LICENSE), for what this repository adds. The SignalRGB plugin repository has no license: the code that
comes from it, in the Radeon plugin and in the files the patches change, belongs to its authors.
The kernel patches, like the Linux files they change, are under the MIT license written at the top of those
files.
