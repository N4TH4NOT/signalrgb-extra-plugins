"""Checks that every patch of patches/manifest.toml still applies to the branches it lists.

Needs git and Python 3.11 or later. Clones each repository without checkout and
applies the patches to the index of each branch, so nothing is written to disk
outside a temporary folder.
"""
import pathlib
import subprocess
import sys
import tempfile
import tomllib

root = pathlib.Path(__file__).resolve().parent.parent
manifest = tomllib.loads((root / "patches" / "manifest.toml").read_text(encoding="utf-8"))
failed = False

with tempfile.TemporaryDirectory() as tmp:
    clones = {}
    for entry in manifest["patch"]:
        patch = root / "patches" / entry["file"]
        for branch in entry["branches"]:
            key = (entry["repository"], branch)
            if key not in clones:
                clone = pathlib.Path(tmp) / f"clone-{len(clones)}"
                subprocess.run(
                    ["git", "clone", "--quiet", "--depth", "1", "--branch", branch, "--filter=blob:none",
                     "--no-checkout", entry["repository"], str(clone)],
                    check=True,
                )
                clones[key] = clone
            clone = clones[key]
            subprocess.run(["git", "-C", str(clone), "read-tree", "HEAD"], check=True)
            result = subprocess.run(
                ["git", "-C", str(clone), "apply", "--cached", "--check", str(patch)],
                capture_output=True, text=True,
            )
            print(f"{entry['file']} on {entry['repository']} ({branch}): {'ok' if result.returncode == 0 else 'FAILED'}")
            if result.returncode != 0:
                print(result.stderr, file=sys.stderr)
                failed = True

sys.exit(1 if failed else 0)
