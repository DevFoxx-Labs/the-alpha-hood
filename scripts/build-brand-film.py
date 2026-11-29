"""
Web copies of a brand film for the homepage film band (components/home/brand-film.tsx).

The owner's master (1920x1080, ~17 MB, with an audio track) is too heavy for a web page. This script makes:

  * 16:9 desktop video, 1280x720         -> WebM (VP9) + MP4 (H.264, faststart)
  * 4:5 phone video, a centre crop at 720x900 -> WebM + MP4 (the logo sits in the centre of the frame)
  * a poster still for each shape (WebP), taken at --poster seconds. The page shows it first, and it is all a
    reduced-motion / Data-Saver visitor ever gets.

Audio is dropped (the band plays muted), and the colours are only re-encoded, never graded (logo-kit rule: no
recolouring). File names carry a content hash, so they can be cached `immutable` (next.config.ts). The names and sizes
are written to lib/brand/films.json, which the page reads.

Run:  python -I scripts/build-brand-film.py <master.mp4> --id logo-intro --poster 7.0
Needs ffmpeg with libvpx-vp9, libx264 and libwebp on PATH.
"""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "brand" / "film"
MANIFEST = ROOT / "lib" / "brand" / "films.json"

COLOUR = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
SHAPES = {
    # name: (filter, width, height)
    "16x9": ("scale=1280:720:flags=lanczos", 1280, 720),
    "4x5": ("crop=ih*4/5:ih,scale=720:900:flags=lanczos", 720, 900),
}
CODECS = {
    "webm": ["-c:v", "libvpx-vp9", "-crf", "40", "-b:v", "650k", "-row-mt", "1", "-deadline", "good", "-cpu-used", "2"],
    "mp4": ["-c:v", "libx264", "-preset", "slow", "-crf", "27", "-profile:v", "high", "-maxrate", "1200k", "-bufsize", "2400k", "-movflags", "+faststart"],
}


def ffmpeg(*args: str) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args], check=True)


def hashed(tmp: Path, stem: str) -> Path:
    digest = hashlib.sha256(tmp.read_bytes()).hexdigest()[:10]
    dest = OUT / f"{stem}.{digest}{tmp.suffix}"
    for old in OUT.glob(f"{stem}.*{tmp.suffix}"):
        old.unlink()
    shutil.move(tmp, dest)  # the temp dir may be on another drive
    return dest


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("master", type=Path)
    p.add_argument("--id", required=True)
    p.add_argument("--poster", type=float, required=True, help="seconds into the film for the poster still")
    a = p.parse_args()
    if not re.fullmatch(r"[a-z0-9-]+", a.id):
        raise SystemExit("--id: lowercase letters, digits and dashes only")
    if not a.master.is_file():
        raise SystemExit(f"not found: {a.master}")
    OUT.mkdir(parents=True, exist_ok=True)

    entry: dict = {}
    with tempfile.TemporaryDirectory() as td:
        for shape, (vf, w, h) in SHAPES.items():
            files: dict = {"width": w, "height": h}
            for ext, codec in CODECS.items():
                tmp = Path(td) / f"v.{ext}"
                ffmpeg("-i", str(a.master), "-an", "-vf", f"{vf},fps=30,format=yuv420p", *codec, *COLOUR, str(tmp))
                dest = hashed(tmp, f"{a.id}-{shape}")
                files[ext] = {"src": f"/brand/film/{dest.name}", "bytes": dest.stat().st_size}
            tmp = Path(td) / "p.webp"
            ffmpeg("-ss", str(a.poster), "-i", str(a.master), "-frames:v", "1", "-vf", vf.replace("1280:720", "1920:1080").replace("720:900", "864:1080"), "-c:v", "libwebp", "-quality", "86", str(tmp))
            dest = hashed(tmp, f"{a.id}-{shape}-poster")
            files["poster"] = {"src": f"/brand/film/{dest.name}", "bytes": dest.stat().st_size}
            entry[shape] = files

    data = json.loads(MANIFEST.read_text("utf8")) if MANIFEST.exists() else {}
    data[a.id] = entry
    MANIFEST.write_text(json.dumps(data, indent=2) + "\n", "utf8")
    for shape, files in entry.items():
        for kind in ("webm", "mp4", "poster"):
            print(f"{shape:5} {kind:6} {files[kind]['bytes']:>9,} B  {files[kind]['src']}")


if __name__ == "__main__":
    main()
