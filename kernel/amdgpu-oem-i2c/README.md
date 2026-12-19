# amdgpu OEM I2C bus for Linux 6.12

Many graphics cards wire their lighting controller to an I2C bus of its own on the GPU. AMD calls it the
OEM bus. Lighting software, such as the Radeon plugin of this repository or OpenRGB, reaches the controller
through it. Linux exposes this bus from version 6.15. The patches here add it to Linux 6.12, the kernel of
Debian 13.

They change the `amdgpu` driver only. You build that one module from Debian's kernel source, and install it
next to Debian's own module. The rest of the kernel stays as Debian ships it.

## Which patches for which card

| Cards | GPU | Display engine | Patches |
|---|---|---|---|
| Radeon RX 400, RX 500 | Polaris 10, 11, 12 | DCE 11.2 | `polaris.patch` |
| Radeon RX Vega 56, RX Vega 64, Radeon VII | Vega 10, 12, 20 | DCE 12 | `common.patch`, then `vega.patch` |
| Radeon RX 5000 | Navi 10, 12, 14 | DCN 2.0 | `common.patch` |
| Radeon RX 6000 | Navi 21, 22, 23, 24 | DCN 3.0, 3.0.2, 3.0.3 | `common.patch` |
| Radeon RX 7000 | Navi 31, 32, 33 | DCN 3.2, 3.2.1 | `common.patch` |
| Radeon RX 9000 | Navi 44, 48 | DCN 4.0.1 | `common.patch` |

- **`common.patch`** registers the OEM bus as an I2C bus. On RX 5000 to RX 9000 cards, Linux 6.12 already
  reads the bus from the VBIOS and sets it up, so this patch is all they need.
- **`vega.patch`** makes Linux 6.12 set up the bus on Vega cards too. It needs `common.patch`.
- **`polaris.patch`** registers the bus on Polaris cards, through older driver code. It stands alone.

The patches change different files, so you can combine them. With a Polaris card and an RX 7000 card in the
same computer, apply `polaris.patch` and `common.patch`.

Other AMD GPUs are not covered: integrated GPUs (Ryzen processors with graphics), Vega M, and older cards
such as the Radeon HD 7000, R7 and R9 series. Linux has no OEM bus code for them, even in its latest
version, and these patches add none.

The card's VBIOS must declare the bus too. No kernel can expose a bus that the VBIOS does not declare.

## Check your card first

`check_oem_i2c.py` needs no root:

```sh
python3 check_oem_i2c.py
```

For each AMD GPU, it reads the GPU family and the VBIOS through the card's render node, and the I2C buses in
`/sys`. It tells you whether the VBIOS declares the OEM bus, whether the running kernel already exposes it,
and which patches to apply. For an Asus TUF RX 7900 XTX on Debian 13:

```
Linux 6.12.118+deb13-amd64: exposes the OEM bus only with the patches in linux-6.12/.

0000:03:00.0  AMD 1002:744c, subsystem 1043:0506
  GPU:      Navi 31 (Radeon RX 7900), display engine DCN 3.2
  VBIOS:    declares the OEM bus: firmware info v3.4, GPIO 0x97, device 0x67 (8-bit 0xce)
  OEM bus:  not exposed by the running kernel.
  Apply:    linux-6.12/common.patch
```

Device `0x67` is the card's ENE lighting controller. If the script cannot open `/dev/dri/renderD*`, add
yourself to the `render` group.

## Or use a newer kernel

Linux 6.15 and later expose the bus on all the cards above, with no patch and no build. Debian 13 has newer
kernels in its [backports](https://backports.debian.org/Instructions/) repository: add `trixie-backports` to
your APT sources, then run `sudo apt install -t trixie-backports linux-image-amd64`. The 6.12 kernel stays
installed, and you can still start it from the boot menu.

| | Patched 6.12 module | Backports kernel |
|---|---|---|
| Kernel | Debian's stable kernel | a newer kernel, tested less than stable |
| After each kernel update | build and install the module again | nothing to do |
| Other kernel modules (DKMS) | unchanged | they must support the newer kernel |

## What you need

- Debian 13 with its 6.12 kernel. On another distribution with a 6.12 kernel, use its own kernel source and
  headers packages instead.
- Root for three steps, once per kernel version: installing the packages, installing the module, and
  updating the boot image. The build runs as your user, and the lighting software needs no root.
- About 2.5 GB of free space. The build takes about a minute on 16 cores, longer on fewer.

## 1. Install the source and the build tools

Build the module from the same kernel version as the one you run:

```sh
sudo apt update && sudo apt full-upgrade     # restart now if this installed a new kernel
sudo apt install build-essential linux-source-6.12 linux-headers-$(uname -r)
uname -v                                             # #1 SMP PREEMPT_DYNAMIC Debian 6.12.121-1 (...)
dpkg-query -W -f='${Version}\n' linux-source-6.12    # 6.12.121-1
```

The last two commands must show the same Debian version, here `6.12.121-1`. If the source is newer, a newer
kernel is installed but not running: restart into it, and run the `apt install` line again for its headers.

`linux-headers` brings the build tools for this kernel, `pahole` included.

## 2. Copy the amdgpu source

As yourself, in a folder of your choice. Start from a fresh copy for each kernel version:

```sh
mkdir -p ~/src && cd ~/src
rm -rf linux-source-6.12
tar -xf /usr/src/linux-source-6.12.tar.xz linux-source-6.12/drivers/gpu/drm/amd
cd linux-source-6.12
```

This takes only the AMD graphics drivers, about 500 MB, out of the kernel source archive.

## 3. Apply the patches

Take the patches for your card from the table, in the `linux-6.12` folder next to this file. For a Radeon
RX 7000 card:

```sh
P=~/signalrgb-extra-plugins/kernel/amdgpu-oem-i2c/linux-6.12   # where you cloned this repository
patch -p1 --fuzz=0 --forward --dry-run < "$P/common.patch"
patch -p1 --fuzz=0 --forward < "$P/common.patch"
```

- The dry run changes nothing. It prints `checking file ...` for each file, and shows whether each part of
  the patch applies.
- Apply each patch of your card the same way, in the order of the table: `common.patch` then `vega.patch`
  for a Vega card, `polaris.patch` alone for a Polaris card.
- The real run must print only `patching file ...` lines, and maybe `Hunk ... succeeded at ... (offset N
  lines)`. If it prints `FAILED`, the source has changed in a way that the patch does not know. Stop there:
  do not build.
- `--fuzz=0` refuses any part whose surrounding lines have changed. `--forward` skips a patch that is
  already applied, with `Reversed (or previously applied) patch detected!  Skipping patch.`
- Each patch begins with a short text: what it changes, and the Linux commits it comes from. `patch` skips
  it.

To check every set of patches against your fresh copy before you apply any:

```sh
python3 ~/signalrgb-extra-plugins/scripts/check_kernel_patches.py --source ~/src/linux-source-6.12
```

## 4. Build the module

As yourself, in `~/src/linux-source-6.12`:

```sh
mkdir -p include/trace
make -C /lib/modules/$(uname -r)/build M="$PWD/drivers/gpu/drm/amd/amdgpu" \
     KCFLAGS="-I$PWD/include/trace" -j$(nproc) modules
```

The empty `include/trace` folder is needed. The driver's trace headers give their own path relative to
`include/trace` in the kernel source. Outside the full source tree, that path leads nowhere, and the build
stops on `amdgpu_trace.h: No such file or directory`. With this folder on the include path, the path leads
to your copy.

Check that the module fits the running kernel. Both lines must be the same:

```sh
/usr/sbin/modinfo -F vermagic drivers/gpu/drm/amd/amdgpu/amdgpu.ko
/usr/sbin/modinfo -F vermagic amdgpu
```

For example: `6.12.121+deb13-amd64 SMP preempt mod_unload modversions`.

## 5. Install the module

Shrink it like Debian's own module, then install it as root:

```sh
cd drivers/gpu/drm/amd/amdgpu
strip --strip-debug amdgpu.ko
xz -f --check=crc32 --lzma2=dict=1MiB amdgpu.ko
sudo install -D -m 644 amdgpu.ko.xz /lib/modules/$(uname -r)/updates/amdgpu-oem-i2c/amdgpu.ko.xz
sudo depmod -a $(uname -r)
sudo update-initramfs -u -k $(uname -r)
/usr/sbin/modinfo -n amdgpu
```

- `strip` removes the debugging data, most of the 600 MB that the build makes. What is left has the size of
  Debian's module: about 4 MB once compressed.
- Modules in `updates` come before Debian's. Debian's module stays in place, untouched.
- Debian loads amdgpu from the boot image, early in the boot. `update-initramfs` puts the new module in it.
- The last command must print the path in `updates/amdgpu-oem-i2c`.

With Secure Boot on, sign the module between `strip` and `xz`: see [Secure Boot](#secure-boot).

Then restart the computer.

## 6. Check the bus

```sh
python3 check_oem_i2c.py
grep -H . /sys/bus/i2c/devices/i2c-*/name | grep -i oem
```

The script now shows the bus: `OEM bus:  /dev/i2c-10 (AMDGPU DM i2c OEM bus). Nothing to do.` The second
command prints a line like `/sys/bus/i2c/devices/i2c-10/name:AMDGPU DM i2c OEM bus`: the bus is `/dev/i2c-10`.
The number can change after a restart. On Polaris, the name of the bus is `AMDGPU i2c bit bus OEM 0x97`.

Lighting software opens the bus through its `/dev/i2c-*` node, which needs the `i2c-dev` module. To load
it now and at every start:

```sh
sudo modprobe i2c-dev
echo i2c-dev | sudo tee /etc/modules-load.d/i2c-dev.conf
```

The kernel log tells you more: `sudo dmesg | grep -iE "oem|taint"`.

- `Failed to add OEM i2c bus`: the driver found the bus, but could not register it.
- `loading out-of-tree module taints kernel` and `module verification failed: signature and/or required key
  missing - tainting kernel`: expected, see [Consequences](#consequences).

## After a kernel update

Each Debian kernel update brings a new kernel version, with its own modules folder. The new kernel runs
Debian's amdgpu module, without the OEM bus, until you build the module again: repeat steps 1 to 5 once you
run the new kernel. Until then, the card keeps the lighting it last had, or goes back to its own effect.
Everything else works as usual.

When APT removes an old kernel, the module you installed for it stays behind. Remove it by hand, with the
version of the removed kernel in place of `VERSION`:

```sh
sudo rm -r /lib/modules/VERSION/updates/amdgpu-oem-i2c
```

## Go back to Debian's module

```sh
sudo rm -r /lib/modules/$(uname -r)/updates/amdgpu-oem-i2c
sudo depmod -a $(uname -r)
sudo update-initramfs -u -k $(uname -r)
```

Restart the computer: Debian's module is back.

### If the computer does not start normally

The patched module is installed for one kernel version only.

- In the boot menu, choose *Advanced options for Debian GNU/Linux*, then another kernel version. It runs
  Debian's module. From there, remove the patched module with the commands above, with the patched kernel's
  version in place of `$(uname -r)`.
- If no other kernel is installed, select the Debian entry in the boot menu and press `e`. At the end of the
  line that starts with `linux`, add `modprobe.blacklist=amdgpu`, then press Ctrl+X. The system starts
  without amdgpu, on a basic display. Remove the patched module with the commands above, then restart.

## Secure Boot

With Secure Boot on, Debian's kernel loads only signed modules. An unsigned amdgpu module does not load,
and the computer starts on a basic display, without amdgpu. `mokutil --sb-state` tells you whether Secure
Boot is on.

To use the patched module with Secure Boot, sign it with a key of your own that the firmware knows (a
Machine Owner Key). Debian's [Secure Boot page](https://wiki.debian.org/SecureBoot#Using_your_key_to_sign_modules)
tells how to make one and enroll it. Then, in step 5, sign the module after `strip` and before `xz`:

```sh
sudo /lib/modules/$(uname -r)/build/scripts/sign-file sha256 \
     /var/lib/shim-signed/mok/MOK.priv /var/lib/shim-signed/mok/MOK.der amdgpu.ko
```

Anyone who can read `MOK.priv` can sign modules that your kernel will trust: keep it readable by root only.

## Consequences

- **Rebuild after each kernel update**, as described above. Until you do, the OEM bus is gone.
- **The whole amdgpu driver is replaced**, by Debian's own source with the patches added. Display, 3D,
  video, power and fan control run the same code as in Debian's module. The same module also drives the AMD
  integrated GPU, if the computer has one. Nothing changes there: integrated GPUs have no OEM bus, and the
  monitor buses work as before.
- **Tainted kernel.** The kernel marks itself as running a module built outside its tree, and unsigned
  unless you signed it (taint flags `O` and `E`). It runs the same. When you report a bug to Debian or to
  the kernel developers, they may ask you to reproduce it with Debian's own module first.
- **The bus is slow, and uses CPU time.** The driver moves each bit itself, and a CPU core waits for it: about
  0.14 ms per byte on an RX 7900 XTX. An animated effect on the 4 LEDs of that card, at 30 frames per second,
  takes about 8% of one core.
- **Unbinding the GPU waits for the bus.** If the GPU is unbound from the driver while a program has the bus
  open, the unbind waits until that program closes it. Linux 6.15 and later do the same.
- **Security fixes still arrive.** A Debian kernel update with an amdgpu fix brings a new kernel version,
  which runs Debian's fixed module until you build yours again from the new source.

## Security

- **Who can use the bus.** The bus becomes a `/dev/i2c-*` node once `i2c-dev` is loaded. Without a udev rule,
  only root can open it. Debian's `i2c-tools` package opens every `/dev/i2c-*` to the `i2c` group, and some
  lighting software ships a rule that opens them to the user at the screen. Any program that runs with that
  access can then read and write the bus, like the other I2C buses of the computer: those of the monitors
  and of the motherboard. That was already the case before: the patches add one bus to the list.
- **What a program can do with it.** It can send any I2C message to the chips on the bus. On the lighting
  controller, that includes the commands that save settings in its memory: a faulty or hostile program can
  change the card's default lighting for good, or leave the controller unusable. Some cards may have other
  chips on this bus, depending on the card maker, and writes at the wrong address can change their
  settings. Give this access only to software you trust.
- **Kernel code.** The patches add about 160 lines to the graphics driver, which runs with the full rights
  of the kernel. They come from Linux, where AMD wrote and reviewed them, and they change nothing else. The
  backport to 6.12 is this repository's own, though: the series was proposed for the 6.12 stable branch,
  and AMD turned it down ([amd-gfx, May 2025](https://lists.freedesktop.org/archives/amd-gfx/2025-May/124218.html)).
- **Where the code comes from.** Build only from Debian's packages, which APT checks against Debian's keys.
  Read the patches before you apply them: they are short, and each one says what it changes.
- **Signing key.** If you sign the module for Secure Boot, the key can make your kernel trust any module.

## How the patches were checked

- They apply with no offset and no fuzz to Debian's `linux-source-6.12` 6.12.121-1 and 6.12.122-1, and to
  Linux 6.12.122, alone and together. `scripts/check_kernel_patches.py` repeats this check every week on
  GitHub Actions, against the latest Linux 6.12.
- The amdgpu module builds with no warnings against Debian's `linux-headers-6.12.121+deb13-amd64` with
  gcc 14: with `common.patch`, with `polaris.patch`, and with all three patches. With `common.patch`, it also
  builds with no warnings against `linux-headers-6.12.122+deb13-amd64`. Its version string and dependencies
  match those of Debian's module.
- `check_oem_i2c.py` has tests on VBIOS images built for them. On an Asus TUF RX 7900 XTX, it finds the OEM
  bus that the VBIOS declares, with the address of the lighting controller.
- `common.patch` runs on an Asus TUF RX 7900 XTX, with Debian's 6.12.122 kernel: the bus appears, the
  lighting controller answers at `0x67`, and the Radeon plugin of this repository sets its colors.
- **Not run on hardware yet:** `vega.patch` and `polaris.patch`.

## Credits and license

The patches are backports of these Linux commits, by Alex Deucher and Geoffrey McRae of AMD, reviewed by
Harry Wentland and Alex Deucher:

| Patch | Linux commits |
|---|---|
| `common.patch` | `0371dbd42367`, `b217105acbfa`, `44810f8de2fb`, `3d5470c97314`, `89923fb7ead4` |
| `vega.patch` | `d957d4a3f8f2`, `2ed83f2cc41e` |
| `polaris.patch` | `20f48be63d1a` |

The files they change are under the MIT license written at their top, and so are the patches.
`check_oem_i2c.py`, its tests and this text are under the [MIT license](../../LICENSE) of this repository.
