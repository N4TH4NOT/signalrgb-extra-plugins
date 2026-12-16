#!/usr/bin/env python3
"""Check that the amdgpu OEM I2C patches still apply to Linux 6.12.

By default it downloads the files that the patches change from the latest 6.12 stable
release: the linux-6.12.y branch on kernel.org, or on its GitHub mirror if kernel.org does
not answer. With --source, it uses a kernel source tree you already have, such as the one
extracted from Debian's linux-source-6.12.

Each set of patches that the README documents is applied in order to a fresh copy with
`patch -p1 --fuzz=0`: line offsets are fine, changed context lines are not.
"""

import argparse
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PATCHES = ROOT / "kernel" / "amdgpu-oem-i2c" / "linux-6.12"
SOURCES = [
    ("kernel.org", "https://git.kernel.org/pub/scm/linux/kernel/git/stable/linux.git/plain/{}?h=linux-6.12.y"),
    ("its GitHub mirror", "https://raw.githubusercontent.com/gregkh/linux/linux-6.12.y/{}"),
]
SETS = [
    ["common"],
    ["common", "vega"],
    ["polaris"],
    ["common", "vega", "polaris"],
    ["polaris", "common", "vega"],
]


def changed_files() -> list:
    files = set()
    for patch in PATCHES.glob("*.patch"):
        files.update(re.findall(r"^\+\+\+ b/(\S+)", patch.read_text(), re.MULTILINE))
    return sorted(files)


def fetch(url: str) -> bytes:
    request = urllib.request.Request(url, headers={"User-Agent": "kernel-patch-check"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                data = response.read()
            # A bot check answers with a web page instead of the file.
            if b"<html" in data[:512].lower():
                raise OSError("got a web page instead of the file")
            return data
        except OSError:
            if attempt == 2:
                raise
            time.sleep(10 * (attempt + 1))


def stable_version(makefile: str) -> str:
    fields = dict(re.findall(r"^(VERSION|PATCHLEVEL|SUBLEVEL) = (\d+)$", makefile, re.MULTILINE))
    if fields.get("VERSION") != "6" or fields.get("PATCHLEVEL") != "12":
        raise OSError("the Makefile is not the one of Linux 6.12")
    return "{VERSION}.{PATCHLEVEL}.{SUBLEVEL}".format(**fields)


def download(files: list, dest: pathlib.Path) -> str:
    """Download the files from the first source that serves them all; return what was used."""
    errors = []
    for name, url in SOURCES:
        try:
            version = stable_version(fetch(url.format("Makefile")).decode(errors="replace"))
            for path in files:
                (dest / path).parent.mkdir(parents=True, exist_ok=True)
                (dest / path).write_bytes(fetch(url.format(path)))
            return f"Linux {version}, linux-6.12.y on {name}"
        except OSError as error:
            errors.append(f"{name}: {error}")
    raise SystemExit("cannot download Linux 6.12: " + "; ".join(errors))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--source", type=pathlib.Path, help="top of a Linux 6.12 source tree")
    args = parser.parse_args()

    files = changed_files()
    with tempfile.TemporaryDirectory() as tmp:
        pristine = pathlib.Path(tmp) / "pristine"
        if args.source:
            for path in files:
                (pristine / path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(args.source / path, pristine / path)
            print(f"Source: {args.source}")
        else:
            print(f"Source: {download(files, pristine)}")

        failed = 0
        for names in SETS:
            work = pathlib.Path(tmp) / "+".join(names)
            shutil.copytree(pristine, work)
            notes = []
            for name in names:
                result = subprocess.run(
                    ["patch", "-p1", "--fuzz=0", "--batch", "--forward", "--no-backup-if-mismatch",
                     "-i", str(PATCHES / f"{name}.patch")],
                    cwd=work, capture_output=True, text=True,
                )
                if result.returncode != 0:
                    print(f"FAIL  {' + '.join(names)}: {name}.patch does not apply\n{result.stdout}{result.stderr}")
                    failed += 1
                    break
                notes += [line.strip() for line in result.stdout.splitlines() if "offset" in line]
            else:
                print(f"ok    {' + '.join(names)}" + "".join(f"\n        {note}" for note in notes))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
