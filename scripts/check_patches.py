"""Checks every patch of patches/manifest.toml against the branches it lists.

On each branch, the patch must still apply, and it must leave the Publisher()
of the plugin it changes as it is. Needs git and Python 3.11 or later. Clones
each repository without checkout and applies the patches to the index of each
branch, so nothing is written to disk outside a temporary folder.
"""
import pathlib
import re
import subprocess
import sys
import tempfile
import tomllib

root = pathlib.Path(__file__).resolve().parent.parent
manifest = tomllib.loads((root / "patches" / "manifest.toml").read_text(encoding="utf-8"))
publisher = re.compile(r"function\s+Publisher\s*\(\s*\)\s*\{\s*return\s+([^;]+);")
failed = False


def git(clone, *args):
    return subprocess.run(["git", "-C", str(clone), *args], capture_output=True, text=True)


def publisher_of(clone, revision_path):
    found = publisher.search(git(clone, "show", revision_path).stdout)
    return found.group(1).strip() if found else None


with tempfile.TemporaryDirectory() as tmp:
    clones = {}
    for entry in manifest["patch"]:
        patch = root / "patches" / entry["file"]
        targets = [t.strip() for t in re.findall(r"^\+\+\+ b/([^\t\r\n]+)", patch.read_text(encoding="utf-8"), re.M)]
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
            result = git(clone, "apply", "--cached", str(patch))
            problems = [result.stderr.strip()] if result.returncode != 0 else []
            if not problems:
                for target in targets:
                    before, after = publisher_of(clone, f"HEAD:{target}"), publisher_of(clone, f":{target}")
                    if before != after:
                        problems.append(f"{target}: the patch changes Publisher() from {before} to {after}")
            print(f"{entry['file']} on {entry['repository']} ({branch}): {'ok' if not problems else 'FAILED'}")
            for problem in problems:
                print(f"  {problem}", file=sys.stderr)
            failed = failed or bool(problems)

sys.exit(1 if failed else 0)
