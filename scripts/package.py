"""Build a reproducible Chrome installation archive from the tracked files."""

import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "inflearn-auto-next"


def main():
    manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
    archive = ROOT / "dist" / f"{EXT.name}-v{manifest['version']}.zip"
    archive.parent.mkdir(exist_ok=True)
    files = [EXT / "manifest.json", EXT / "auto-next.js", EXT / "설치방법.txt", ROOT / "LICENSE"]
    with ZipFile(archive, "w") as bundle:
        for path in files:
            entry = ZipInfo(f"{EXT.name}/{path.name}")
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            bundle.writestr(entry, path.read_bytes(), compress_type=ZIP_DEFLATED)
    print(archive.name)


if __name__ == "__main__":
    main()
