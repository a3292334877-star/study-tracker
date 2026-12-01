"""把 web 源码同步到 android/assets/www（打包前必须跑一次）。

Use --check to report drift without writing files.
"""
import argparse
import filecmp
import os
from pathlib import Path
import shutil
import sys

PROJ = Path(__file__).resolve().parent.parent
DST = PROJ / "android" / "assets" / "www"
FILES = ["index.html", "manifest.webmanifest", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png"]
DIRS = ["css", "js"]


def rel(path):
    return path.relative_to(PROJ).as_posix()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="fail if the Android web assets differ")
    args = parser.parse_args()
    if not DST.is_dir():
        parser.error(f"destination is not a directory: {DST}")

    changed = 0
    checked = 0
    expected = set()

    def sync_file(src, dst):
        nonlocal changed, checked
        if not src.is_file():
            print("missing source", rel(src), file=sys.stderr)
            return 1
        expected.add(dst.resolve())
        checked += 1
        if not dst.is_file() or not filecmp.cmp(src, dst, shallow=False):
            print(("drift" if args.check else "updated"), rel(dst))
            changed += 1
            if not args.check:
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
        return 0

    errors = 0
    for name in FILES:
        errors += sync_file(PROJ / name, DST / name)

    for directory in DIRS:
        root = PROJ / directory
        if not root.is_dir():
            print("missing source directory", rel(root), file=sys.stderr)
            errors += 1
            continue
        for base, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if not Path(base, d).is_symlink()]
            for name in files:
                if name.endswith((".map", ".DS_Store")):
                    continue
                src = Path(base, name)
                errors += sync_file(src, DST / src.relative_to(PROJ))

    for directory in DIRS:
        root = DST / directory
        if not root.is_dir():
            continue
        for base, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if not Path(base, d).is_symlink()]
            for name in files:
                dst = Path(base, name)
                if dst.resolve() not in expected:
                    print(("stale" if args.check else "removed stale"), rel(dst))
                    changed += 1
                    if not args.check:
                        dst.unlink()

    action = "drift" if args.check else "synced"
    print(f"{action}: {changed} file(s); checked {checked} -> {DST}")
    return 1 if errors or (args.check and changed) else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError) as error:
        print(f"sync-www: {error}", file=sys.stderr)
        raise SystemExit(1) from error
