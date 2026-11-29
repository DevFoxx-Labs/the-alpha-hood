"""
Web copies of a brand film for the homepage film band (components/home/brand-film.tsx).

The owner's master (1920x1080, ~17 MB, with an audio track) is too heavy for a web page. This script makes:

  * 16:9 desktop video, 1280x720         -> WebM (VP9) + MP4 (H.264, faststart)
  * 4:5 phone video, a centre crop at 720x900 -> WebM + MP4 (the logo sits in the centre of the frame)
  * a poster still for each shape (WebP), taken at --poster seconds. The page shows it first, and it is all a
    reduced-motion / Data-Saver visitor ever gets.

Audio is dropped unless `--audio` is given (see below), and the colours are only re-encoded, never graded (logo-kit rule: no
recolouring). File names carry a content hash, so they can be cached `immutable` (next.config.ts). The names and sizes
are written to lib/brand/films.json, which the page reads.

`--audio` keeps the soundtrack (Opus 64 kbps in WebM, AAC 96 kbps in MP4, loudness-normalised to -16 LUFS) for a
film with a "Sound on" button: it still autoplays muted (browsers allow only that); the visitor taps to unmute. Without
it the audio is dropped. The manifest records `audio`.

A wide 21:9 version comes from its own master (`--ultrawide <master-21x9.mp4>`, `--shapes 16x9,21x9`): the page shows
it on screens where a full-width 16:9 film would be taller than 85 % of the screen (most laptop / desktop windows),
so the film fills the width with no empty sides and nothing cropped. It is scaled to 1680x720, never cropped.

A film whose text is burned into the frame (captions at an edge) must not be cropped: build it with `--shapes 16x9`
and every screen gets the full 16:9 frame. The film's length goes into the manifest (`seconds`) so the size budget
can be checked per second (web-performance §6b: ~800 kbps).

Run:  python -I scripts/build-brand-film.py <master.mp4> --id logo-intro --poster 7.0
      python -I scripts/build-brand-film.py <walkthrough.mp4> --id store-walkthrough --poster 27.0 --audio           --shapes 16x9,21x9 --ultrawide <walkthrough-21x9.mp4>
Needs ffmpeg (+ ffprobe) with libvpx-vp9, libx264 and libwebp on PATH.
"""

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

AUDIO = {
    "webm": ["-c:a", "libopus", "-b:a", "64k", "-ac", "2", "-ar", "48000"],
    "mp4": ["-c:a", "aac", "-b:a", "96k", "-ac", "2", "-ar", "48000"],
}
LOUDNORM = "loudnorm=I=-16:TP=-1.5:LRA=11"

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "public" / "brand" / "film"
MANIFEST = ROOT / "lib" / "brand" / "films.json"

COLOUR = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"]
SHAPES = {
    # name: (filter, width, height)
    "16x9": ("scale=1280:720:flags=lanczos", 1280, 720),
    "4x5": ("crop=ih*4/5:ih,scale=720:900:flags=lanczos", 720, 900),
    # From the --ultrawide master (already 21:9), scaled only.
    "21x9": ("scale=1680:720:flags=lanczos", 1680, 720),
}
POSTER = {"16x9": "1920:1080", "4x5": "864:1080", "21x9": "2520:1080"}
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
    p.add_argument("--audio", action="store_true", help="keep the soundtrack (for a film with a Sound on button)")
    p.add_argument("--shapes", default="16x9,4x5", help="comma list of 16x9 / 4x5 / 21x9 (16x9 is always built)")
    p.add_argument("--ultrawide", type=Path, help="21:9 master for the 21x9 shape")
    a = p.parse_args()
    if not re.fullmatch(r"[a-z0-9-]+", a.id):
        raise SystemExit("--id: lowercase letters, digits and dashes only")
    if not a.master.is_file():
        raise SystemExit(f"not found: {a.master}")
    shapes = {s.strip() for s in a.shapes.split(",") if s.strip()} | {"16x9"}
    if not shapes <= SHAPES.keys():
        raise SystemExit(f"--shapes: choose from {', '.join(SHAPES)}")
    if "21x9" in shapes and not (a.ultrawide and a.ultrawide.is_file()):
        raise SystemExit("--shapes 21x9 needs --ultrawide <master-21x9.mp4>")
    OUT.mkdir(parents=True, exist_ok=True)
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(a.master)], check=True, capture_output=True, text=True)
    seconds = round(float(probe.stdout.strip()), 2)

    entry: dict = {"seconds": seconds, "audio": a.audio}
    with tempfile.TemporaryDirectory() as td:
        for shape, (vf, w, h) in SHAPES.items():
            if shape not in shapes:
                for old in OUT.glob(f"{a.id}-{shape}.*"):
                    old.unlink()
                for old in OUT.glob(f"{a.id}-{shape}-poster.*"):
                    old.unlink()
                continue
            files: dict = {"width": w, "height": h}
            for ext, codec in CODECS.items():
                tmp = Path(td) / f"v.{ext}"
                sound = [*AUDIO[ext], "-af", LOUDNORM] if a.audio else ["-an"]
                src = a.ultrawide if shape == "21x9" else a.master
                ffmpeg("-i", str(src), "-vf", f"{vf},fps=30,format=yuv420p", *codec, *sound, *COLOUR, str(tmp))
                dest = hashed(tmp, f"{a.id}-{shape}")
                files[ext] = {"src": f"/brand/film/{dest.name}", "bytes": dest.stat().st_size}
            tmp = Path(td) / "p.webp"
            ffmpeg("-ss", str(a.poster), "-i", str(src), "-frames:v", "1", "-vf", vf.replace(f"{w}:{h}", POSTER[shape]), "-c:v", "libwebp", "-quality", "86", str(tmp))
            dest = hashed(tmp, f"{a.id}-{shape}-poster")
            files["poster"] = {"src": f"/brand/film/{dest.name}", "bytes": dest.stat().st_size}
            entry[shape] = files

    data = json.loads(MANIFEST.read_text("utf8")) if MANIFEST.exists() else {}
    data[a.id] = entry
    MANIFEST.write_text(json.dumps(data, indent=2) + "\n", "utf8")
    for shape, files in entry.items():
        if shape in ("seconds", "audio"):
            continue
        for kind in ("webm", "mp4", "poster"):
            print(f"{shape:5} {kind:6} {files[kind]['bytes']:>9,} B  {files[kind]['src']}")


if __name__ == "__main__":
    main()
