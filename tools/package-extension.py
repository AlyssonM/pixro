"""Build a deterministic Pixro extension ZIP from tracked runtime files."""
from pathlib import Path
import json
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
ext = root / "extension"
manifest = json.loads((ext / "manifest.json").read_text(encoding="utf-8"))
assert manifest["name"] == "Pixro" and manifest["manifest_version"] == 3
target = root / "build" / f"Pixro-extension-{manifest['version']}.zip"
target.parent.mkdir(exist_ok=True)
files = """approve.html approve.js background.js bot.png brand.png content.js
inpage.js manifest.json popup.html popup.js wallet.css wallet.svg""".split()
with ZipFile(target, "w") as archive:
    for name in sorted(files):
        archive.writestr(ZipInfo(name), (ext / name).read_bytes(), compress_type=ZIP_DEFLATED)
    archive.writestr(ZipInfo("LICENSE"), (root / "LICENSE").read_bytes(), compress_type=ZIP_DEFLATED)
with ZipFile(target) as archive:
    assert archive.testzip() is None
    assert all(archive.read(name) == (ext / name).read_bytes() for name in files)
print(target.name)
