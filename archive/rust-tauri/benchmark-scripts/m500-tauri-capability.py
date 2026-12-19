#!/usr/bin/env python3
"""Replay the packaged WKWebView UI export with synthetic projects only."""

import argparse
import array
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import plistlib
import signal
import shutil
import subprocess
import tempfile
import time


WIDTH, HEIGHT, FPS = 1280, 720, 30
HTML_COLOR = (237, 32, 170)
BACKGROUND = (22, 22, 22)
FOOTAGE = ((48, 96, 224), (32, 192, 64))
CASES = ("html", "control")
BUNDLE_ID = "studio.orbital.editor"
BINARY = "orbital-desktop-tauri2"
REPO = Path(__file__).resolve().parents[2]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def validate_bundle_identity(identity):
    require(identity.get("CFBundleIdentifier") == BUNDLE_ID and identity.get("CFBundleExecutable") == BINARY,
            "Use the standard Tauri 2 Wry release bundle")


def run(*args):
    return subprocess.check_output(args, timeout=60, stdin=subprocess.DEVNULL)


def ffmpeg(*args):
    return run("ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", *args)


def probe(path, *args):
    return json.loads(run("ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", *args, "-of", "json", path))


def digest(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def record(event, **data):
    print(json.dumps({"event": event, **data}, ensure_ascii=False), flush=True)


def make_projects(root):
    original = root / "source"
    original.mkdir()
    ffmpeg("-f", "lavfi", "-i", "color=0x3060e0:s=320x180:r=30:d=1",
           "-vf", "drawbox=c=0x20c040:t=fill:enable='gte(t,0.5)'",
           "-an", "-c:v", "libvpx-vp9", "-threads", "1", original / "footage.webm")
    ffmpeg("-f", "lavfi", "-i", "sine=f=440:r=48000:d=1", "-c:a", "pcm_s16le", original / "tone.wav")
    for name in CASES:
        folder = root / name
        shutil.copytree(original, folder / "assets")
        html = """<rect id="html-only" x={64} y={72} width={512} height={576} end={1}>
        <htmlPaint><div style={{width: "100%", height: "100%", background: "#ed20aa"}} /></htmlPaint>
      </rect>""" if name == "html" else ""
        source = f"""export default function Project() {{
  return <stage id="stage" background="#161616">
    <scene id="scene" width={{{WIDTH}}} height={{{HEIGHT}}} workarea={{[0, 1]}} fill="#161616" active>
      {html}
      <video id="footage" src="footage.webm" x={{640}} y={{0}} width={{640}} height={{720}} end={{1}} />
      <audio id="tone" src="tone.wav" x={{0}} y={{0}} width={{1}} height={{1}} end={{1}} />
    </scene>
  </stage>;
}}
"""
        (folder / "index.tsx").write_text(source)
        config = {"format": "mp4", "video": {"codec": "avc", "fps": FPS, "resolution": HEIGHT, "bitrate": 7_000_000},
                  "audio": {"enabled": True, "codec": "aac", "sampleRate": 48_000}}
        package = {"name": name, "displayName": f"M500 {name}", "private": True, "type": "module", "main": "index.tsx",
                   "diffusion": {"initialized": True, "export": {"scene": config}}}
        (folder / "package.json").write_text(json.dumps(package, indent=2) + "\n")
        assets = []
        for file, media in [("footage.webm", dict(type="VIDEO", mimeType="video/webm", width=320, height=180,
                                                  frameRate=FPS, bitRate=200_000)),
                            ("tone.wav", dict(type="AUDIO", mimeType="audio/wav", sampleRate=48_000, channels=1))]:
            relative = f"assets/{file}"
            assets.append(dict(id=digest(folder / relative)[:16], path=file, source=relative, duration=1,
                               createdAt="2000-01-01T00:00:00.000Z", **media))
        # JSON is a valid YAML document. This is the existing project asset schema.
        (folder / "assets.yml").write_text(json.dumps(dict(version=1, folders=[], assets=assets), indent=2) + "\n")


def pixels(frame, x, y, color):
    # Sample an interior patch away from boundaries and compression ringing.
    hits = 0
    for row in range(y - 4, y + 4):
        for col in range(x - 4, x + 4):
            start = 3 * (row * 160 + col)
            hits += all(abs(actual - expected) <= 26 for actual, expected in zip(frame[start:start+3], color, strict=True))
    return hits


def inspect(path, name, expected_codec="h264"):
    info = probe(path, "-show_streams", "-show_format")
    container = info["format"]
    tags = container.get("tags", {})
    major = tags.get("major_brand", "")
    compatible = tags.get("compatible_brands", "")
    mp4_brands = ("mp41", "mp42")
    # Mediabunny uses isom (iso5 when fragmented) with mp41 compatibility.
    require("mp4" in container["format_name"].split(",") and (
        major in mp4_brands or (major in ("isom", "iso5") and
                               any(compatible[i:i+4] in mp4_brands for i in range(0, len(compatible), 4)))
    ), f"{name}: MP4 brand required (major={major!r}, compatible={compatible!r})")
    tracks = {kind: [stream for stream in info["streams"] if stream["codec_type"] == kind] for kind in ("video", "audio")}
    require(len(tracks["video"]) == len(tracks["audio"]) == 1, f"{name}: expected one video and one audio track")
    video, audio = tracks["video"][0], tracks["audio"][0]
    require(video["codec_name"] == expected_codec
            and audio["codec_name"] == "aac", f"{name}: MP4/{expected_codec}/AAC required")
    require((video["width"], video["height"]) == (WIDTH, HEIGHT), f"{name}: wrong output size")
    require(int(audio["sample_rate"]) == 48_000, f"{name}: wrong AAC sample rate")
    frames = probe(path, "-select_streams", "v:0", "-show_frames", "-show_entries",
                   "frame=best_effort_timestamp_time,duration_time")["frames"]
    pts = [float(frame["best_effort_timestamp_time"]) for frame in frames]
    require(len(pts) == FPS and all(abs(value - index / FPS) <= 0.001 for index, value in enumerate(pts)),
            f"{name}: unexpected decoded frame count or PTS")
    end = pts[-1] + float(frames[-1]["duration_time"])
    require(abs(end - 1) <= 0.001, f"{name}: unexpected video endpoint")
    rgb = ffmpeg("-protocol_whitelist", "file,pipe", "-i", path, "-map", "0:v:0", "-vf", "scale=160:90",
                 "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-threads", "1", "-f", "rawvideo", "-")
    size = 160 * 90 * 3
    require(len(rgb) == size * FPS, f"{name}: incomplete RGB decode")
    hits = []
    for offset, footage in zip((0, len(rgb) - size), FOOTAGE, strict=True):
        frame = rgb[offset:offset+size]
        html_hits = pixels(frame, 40, 45, HTML_COLOR)
        hits.append(dict(html=html_hits, background=pixels(frame, 40, 45, BACKGROUND),
                         footage=pixels(frame, 120, 45, footage)))
    packets = probe(path, "-select_streams", "a:0", "-show_packets")["packets"]
    require(packets, f"{name}: no AAC packets")
    first = float(packets[0]["pts_time"])
    last = float(packets[-1]["pts_time"]) + float(packets[-1]["duration_time"])
    pcm = array.array("f", ffmpeg("-protocol_whitelist", "file,pipe", "-i", path, "-map", "0:a:0",
                                  "-ac", "1", "-ar", "48000", "-f", "f32le", "-"))
    audio_frames = probe(path, "-select_streams", "a:0", "-show_frames")["frames"]
    require(audio_frames, f"{name}: no decoded AAC frames")
    decoded_first = float(audio_frames[0]["best_effort_timestamp_time"])
    decoded_last = float(audio_frames[-1]["best_effort_timestamp_time"]) + int(audio_frames[-1]["nb_samples"]) / int(audio["sample_rate"])
    levels = []
    for start in (4800, 40800):
        window = pcm[start:start+4800]
        require(len(window) == 4800, f"{name}: incomplete tone decode")
        power = sum(sample * sample for sample in window) / len(window)
        amplitude = 2 * abs(sum(sample * complex(math.cos(phase), math.sin(phase)) for sample, phase in
                                zip(window, (2 * math.pi * 440 * i / 48000 for i in range(len(window))), strict=True))) / len(window)
        levels.append(dict(rms=math.sqrt(power), tone440=amplitude))
    failures = []
    for point in hits:
        if not (point["html"] >= 60 if name == "html" else point["html"] == 0 and point["background"] >= 60):
            failures.append("HTML-only region differs from the expected arm color")
        if point["footage"] < 60:
            failures.append("decoded footage color missing")
    if max(abs(first), abs(last - end), abs(decoded_first), abs(decoded_last - end), abs(len(pcm)/48000 - 1)) > 1/FPS:
        failures.append("AAC packet or decoded endpoint differs by more than one frame")
    if any(not (0.02 <= level["rms"] <= 0.20 and level["tone440"] >= 0.02) for level in levels):
        failures.append("440 Hz tone missing or outside level bounds")
    return dict(arm=name, sha256=digest(path), bytes=path.stat().st_size, fps=FPS, pts=pts, videoEnd=end,
                videoCodec=video["codec_name"], audioCodec=audio["codec_name"], pixels=hits,
                aacPacketExtent=[first, last], decodedAudioExtent=[decoded_first, decoded_last],
                decodedAudioSamples=len(pcm), audioLevels=levels, failures=failures)


def self_test(root):
    identity = {"CFBundleIdentifier": "studio.orbital.editor", "CFBundleExecutable": "orbital-desktop-tauri2"}
    validate_bundle_identity(identity)
    for field, value in (
        ("CFBundleIdentifier", "studio.diffusion.orbital.tauri2"),
        ("CFBundleIdentifier", "studio.diffusion.editor"),
        ("CFBundleExecutable", "wrong-executable"),
    ):
        try:
            validate_bundle_identity({**identity, field: value})
        except RuntimeError:
            record("self-test-bundle-identity-rejected", field=field, value=value)
        else:
            raise AssertionError(f"Bundle identity gate accepted {field}={value}")
    make_projects(root)
    for name in CASES:
        project = root / name
        asset = project / "assets" / "footage.webm"
        assert probe(asset, "-select_streams", "v:0", "-show_entries", "stream=codec_name")["streams"][0]["codec_name"] == "vp9"
        assert ("<htmlPaint>" in (project / "index.tsx").read_text()) == (name == "html")
        color = "0xed20aa" if name == "html" else "0x161616"
        output = root / f"{name}.mp4"
        ffmpeg("-protocol_whitelist", "file,pipe", "-i", asset, "-protocol_whitelist", "file,pipe", "-i", project / "assets/tone.wav",
               "-vf", f"scale=640:720,pad=1280:720:640:0:color={color}", "-c:v", "libvpx-vp9", "-threads", "1",
               "-c:a", "aac", output)
        assert inspect(output, name, "vp9")["failures"] == []
        other = "control" if name == "html" else "html"
        assert "HTML-only region differs from the expected arm color" in inspect(output, other, "vp9")["failures"]
        try:
            inspect(output, name)
        except RuntimeError as error:
            assert "MP4/h264/AAC required" in str(error)
        else:
            raise AssertionError("VP9 bypassed the production AVC gate")
    mov = root / "quicktime.mp4"
    ffmpeg("-protocol_whitelist", "file,pipe", "-i", root / "control.mp4", "-c:v", "mpeg4", "-threads", "1",
           "-c:a", "copy", "-f", "mov", mov)
    try:
        inspect(mov, "quicktime", "mpeg4")
    except RuntimeError as error:
        assert "MP4 brand required (major='qt  ', compatible='qt  ')" in str(error)
        record("self-test-mov-rejected", error=str(error))
    else:
        raise AssertionError("QuickTime bypassed the MP4 brand gate")
    record("self-test-passed", arms=list(CASES))


def gui_probe(root, bundle):
    require(platform.system() == "Darwin" and platform.machine() == "arm64", "A macOS arm64 desktop is required")
    bundle = bundle.resolve(strict=True)
    require(bundle.suffix == ".app" and bundle.is_dir(), "Select a packaged Tauri 2 .app")
    # The OS-owned AppKit and WKWebView processes also need an offline clean desktop.
    native_temp = Path(os.fsdecode(run("/usr/bin/getconf", "DARWIN_USER_TEMP_DIR")).strip()).resolve(strict=True)
    require(native_temp.is_relative_to("/private/var/folders"), "Unexpected Darwin temp location")
    launch_dir = native_temp / "orbital"
    require(not launch_dir.exists() and not launch_dir.is_symlink(), "A clean desktop account with no Orbital launch state is required")
    real_home = Path.home().resolve(strict=True)
    app = root / "M500 Tauri.app"
    shutil.copytree(bundle, app, symlinks=True)
    for path in app.rglob("*"):
        require(not path.is_symlink() or path.resolve(strict=True).is_relative_to(app), "App symlink escapes the copied bundle")
    plist = app / "Contents/Info.plist"
    with plist.open("rb") as data:
        identity = plistlib.load(data)
    validate_bundle_identity(identity)
    run("/usr/bin/codesign", "--verify", "--deep", "--strict", app)
    binary = app / "Contents/MacOS" / BINARY
    home, temp, outputs = (root / name for name in ("home", "tmp", "output"))
    for directory in (home, temp, outputs):
        directory.mkdir(mode=0o700)
    make_projects(root)
    input_hashes = {name: {str(file.relative_to(root / name)): digest(file)
                           for file in sorted((root / name).rglob("*")) if file.is_file()} for name in CASES}
    record("manifest", checkout=run("git", "-C", REPO, "rev-parse", "HEAD").decode().strip(),
           appInputsDirty=bool(run("git", "-C", REPO, "status", "--porcelain", "--", "apps/desktop-tauri2", "apps/web", "packages", "scripts/tauri2")),
           bundleVersion=identity.get("CFBundleShortVersionString"), bundleExecutableHashes={file.name: digest(file)
               for file in sorted(binary.parent.iterdir()) if file.is_file()},
           os=platform.mac_ver()[0], architecture=platform.machine(), osBuild=run("/usr/bin/sw_vers", "-buildVersion").decode().strip(),
           decoder=run("ffmpeg", "-version").decode().splitlines()[0],
           source="synthetic VP9/WebM color step, 440 Hz PCM/WAV and TSX", seed="fixed by construction", license="CC0-1.0",
           fps=FPS, size=[WIDTH, HEIGHT], duration=1, expected="AVC/AAC MP4, changing footage, audible tone, HTML-only pixels in treatment",
           files=input_hashes)
    policy = root / "local.sb"
    policy.write_text(f'''(version 1)
(allow default)
(deny network*)
(allow network-bind network-inbound (local ip "localhost:*"))
(allow network-outbound (remote ip "localhost:*"))
(allow network-bind network-inbound network-outbound (local unix-socket (subpath {json.dumps(str(root))}) (subpath {json.dumps(str(launch_dir))})))
(deny file-read* file-write* (subpath "/Users") (subpath {json.dumps(str(real_home))}))
(deny file-write* (subpath "/private/tmp") (subpath {json.dumps(str(native_temp.parent))}))
(allow file-write* (subpath {json.dumps(str(root))}) (subpath {json.dumps(str(native_temp))}))
''')
    env = {"HOME": str(home), "CFFIXED_USER_HOME": str(home), "TMPDIR": str(temp),
           "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}
    app_process = None
    launch_dir.mkdir(mode=0o700)
    try:
        app_process = subprocess.Popen(["/usr/bin/sandbox-exec", "-f", policy, binary], cwd=root, env=env,
                                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                       start_new_session=True)
        failed = []
        for name in CASES:
            output = outputs / f"{name}.mp4"
            print(f"Open {root / name} via the dashboard, trust the synthetic project, and use Export Video.\n"
                  f"Save as {output} using MP4, H.264, 720p, 30 fps and AAC enabled at 48 kHz.", flush=True)
            deadline = time.monotonic() + 240
            while not output.exists():
                require(app_process.poll() is None, f"{name}: packaged app exited before saving")
                require(time.monotonic() < deadline, f"{name}: timed out waiting for the committed UI export")
                time.sleep(0.25)
            require(output.is_file() and not output.is_symlink(), f"{name}: expected a regular export file")
            for relative, expected in input_hashes[name].items():
                if relative == "index.tsx" or relative.startswith("assets/"):
                    require(digest(root / name / relative) == expected, f"{name}: measured fixture source changed")
            result = inspect(output, name)
            record("decoded", **result)
            if result["failures"]:
                failed.append(name)
        require(not failed, f"Decoded gate failed for {', '.join(failed)}")
        record("capability-gate-passed", scope="two synthetic UI saves only")
    finally:
        if app_process:
            for sig in (signal.SIGTERM, signal.SIGKILL):
                try:
                    os.killpg(app_process.pid, sig)
                except ProcessLookupError:
                    break
                if sig == signal.SIGTERM:
                    time.sleep(2)
            app_process.wait(timeout=5)
        key = hashlib.sha256(BUNDLE_ID.encode()).hexdigest()
        for leaf in (f"{key[:32]}.s", f"{key}.lock"):
            (launch_dir / leaf).unlink(missing_ok=True)
        if launch_dir.is_dir():
            launch_dir.rmdir()


def interrupted(_signal, _frame):
    raise InterruptedError("Operator stopped the capability probe")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--self-test", action="store_true")
    mode.add_argument("--run", type=Path, metavar="BUNDLE")
    parser.add_argument("--isolated-offline-desktop", action="store_true", help="confirm a clean, disconnected macOS GUI account")
    args = parser.parse_args()
    if args.run and not args.isolated_offline_desktop:
        parser.error("GUI replay requires a clean, disconnected macOS desktop")
    if args.run:
        signal.signal(signal.SIGINT, interrupted)
        signal.signal(signal.SIGTERM, interrupted)
    try:
        with tempfile.TemporaryDirectory(prefix="m500-tauri-", dir="/private/tmp" if platform.system() == "Darwin" else None) as directory:
            if args.self_test:
                self_test(Path(directory))
            else:
                gui_probe(Path(directory), args.run)
    except (OSError, RuntimeError, KeyError, ValueError, StopIteration, subprocess.SubprocessError) as error:
        record("probe-failed", error=str(error))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
