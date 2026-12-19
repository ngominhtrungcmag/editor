#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Check Tauri 2 baseline coverage offline. The two-arm capability JSONL is a separate prerequisite."""
import json
import math
from pathlib import Path
import re
from statistics import median
import sys


# Each scene needs a decoded pixel oracle appropriate to its content.
CASES = {
    "vector-1080p": {"scene": (1920, 1080, False, "vector")},
    "footage-4k": {"scene": (3840, 2160, False, "footage")},
    "overlay-aac": {"scene": (None, None, True, "footage", "overlay", "tone", "quiet")},
    "vietnamese-subtitle": {"scene": (None, None, False, "vietnamese-text")},
    "many-layers": {"scene": (None, None, False, "layer-order")},
    "whygrain-proxy": {
        "intro": (None, None, True, "footage", "graphics", "tone", "quiet", "cut-end"),
        "outro": (None, None, True, "captions", "tone", "quiet", "cut-start"),
    },
    "html-fallback": {
        "html": (None, None, True, "footage", "tone", "html-region", "whole-scene-fallback"),
        "control": (None, None, True, "footage", "tone", "background-region", "html-region-absent"),
    },
}
SPANS = {"open", "compile", "mount", "asset-decode", "update", "raster",
         "frame-construction", "video-submit-wait", "encode-mux", "commit"}
PHASES = ["cold"] + ["warmup"] * 3
ROLES = {"host", "web-content", "web-gpu", "web-network", "child"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def validate_scene(fixture, output, contract):
    width, height, audio, *checks = contract
    size = fixture["size"]
    require(isinstance(size, list) and len(size) == 2 and all(type(v) is int and v > 0 for v in size),
            "invalid fixture size")
    require(width is None or size == [width, height], "required resolution missing")
    require(type(fixture["audio"]) is bool and (audio is None or fixture["audio"] == audio),
            "wrong fixture audio configuration")
    numerator, denominator = fixture["fps"]
    start, end = fixture["range"]
    require(all(type(v) is int for v in (numerator, denominator, start, end))
            and numerator > 0 and denominator > 0 and 0 <= start < end, "invalid FPS or frame range")
    frame = denominator / numerator
    duration = (end - start) * frame
    require(output["size"] == size and output["container"] == "mp4"
            and output["videoCodec"] == "h264" and output["audioCodec"] == ("aac" if fixture["audio"] else None),
            "output does not match MP4/AVC/AAC fixture")
    pts = output["decodedPtsSeconds"]
    tolerance = min(.001, frame / 4)
    require(len(pts) == end - start and all(number(t) and abs(t - i * frame) <= tolerance
                                           for i, t in enumerate(pts)), "decoded frame count or PTS mismatch")
    video_end = output["videoEndSeconds"]
    require(number(video_end) and abs(video_end - duration) <= tolerance, "video endpoint mismatch")
    if fixture["audio"]:
        for field in ("aacPacketExtentSeconds", "decodedAudioExtentSeconds"):
            first, last = output[field]
            require(number(first) and number(last) and first < last
                    and max(abs(first), abs(last - video_end)) <= frame, f"{field}: A/V drift exceeds one frame")
    require(digest(fixture["oracleSha256"]) and digest(output["outputSha256"])
            and digest(output["decodedEvidenceSha256"]), "missing oracle, output or decoded evidence digest")
    require(all(output["checks"].get(check) is True for check in checks), "missing or failing content oracle")


def validate_sample(sample, fixtures, contracts):
    require(sample["status"] == "complete", "incomplete sample")
    require(set(sample["outputs"]) == set(contracts), "missing or extra scene outputs")
    for scene, contract in contracts.items():
        validate_scene(fixtures[scene], sample["outputs"][scene], contract)
    wall = sample["wallMs"]
    cpu = sample["cpuSeconds"]
    require(number(wall) and wall > 0 and number(cpu) and cpu >= 0, "invalid wall or CPU")
    spans = sample["spansMs"]
    require(set(spans) == SPANS, "missing or unknown stage span")
    for stage, intervals in spans.items():
        if stage == "asset-decode" and intervals is None:
            require(not any("footage" in spec for spec in contracts.values()), "footage decode span is missing")
            continue
        require(bool(intervals) and all(number(a) and number(b) and 0 <= a <= b <= wall
                                        for a, b in intervals), "stage span falls outside wall")
    rss = sample["rss"]
    times = [entry["atMs"] for entry in rss]
    require(len(times) >= 2 and all(number(t) for t in times)
            and times[0] == 0 and times[-1] == wall
            and all(a < b for a, b in zip(times, times[1:])), "RSS needs ordered wall-boundary samples")
    totals = []
    roles_by_pid = {}
    host_pids = set()
    saw_web_content = False
    for entry in rss:
        processes = entry["processes"]
        pids = set()
        roles = []
        total = 0
        for process in processes:
            pid, role, kib = process["pid"], process["role"], process["rssKiB"]
            require(type(pid) is int and pid > 0 and pid not in pids and role in ROLES
                    and type(kib) is int and kib > 0, "invalid or duplicate RSS process")
            require(roles_by_pid.setdefault(pid, role) == role, "RSS process role changed within the sample")
            pids.add(pid)
            roles.append(role)
            if role == "host":
                host_pids.add(pid)
            total += kib
        require(roles.count("host") == 1, "RSS snapshot needs one attributed host")
        saw_web_content |= "web-content" in roles
        totals.append(total)
    require(saw_web_content, "no attributable WebKit WebContent RSS")
    require(len(host_pids) == 1, "RSS host changed within the sample")
    return {"wallMs": wall, "cpuSeconds": cpu, "peakRssKiB": max(totals),
            "rssMaxGapMs": max(b - a for a, b in zip(times, times[1:]))}


def summarize(values):
    ordered = sorted(values)
    return {"min": ordered[0], "median": median(ordered),
            "p95": ordered[math.ceil(len(ordered) * .95) - 1], "max": ordered[-1]}


def validate(report):
    require(isinstance(report, dict) and type(report.get("schema")) is int and report["schema"] == 1
            and report.get("scope") in ("synthetic", "tauri2-wkwebview"),
            "expected a baseline JSON report; capability probe JSONL is separate")
    require(all(digest(report[key]) for key in ("bundleSha256", "sourceManifestSha256")),
            "missing bundle or source provenance digest")
    cases = report["cases"]
    require(set(cases) == set(CASES), "expected exactly the seven M5.00 cases")
    summary = {}
    for name, contracts in CASES.items():
        try:
            case = cases[name]
            require(digest(case["fixtureSha256"]) and set(case["scenes"]) == set(contracts),
                    "missing fixture digest or scene contract")
            if name == "html-fallback":
                treatment, control = (case["scenes"][arm] for arm in ("html", "control"))
                require(all(treatment[key] == control[key] for key in ("size", "fps", "range")),
                        "HTML treatment and control must use matching export settings")
            trials = case["trials"]
            phases = [trial["phase"] for trial in trials]
            require(phases[:4] == PHASES and len(phases) >= 14 and set(phases[4:]) == {"measured"},
                    "expected cold, three warmups and at least ten measured trials")
            metrics = [validate_sample(trial, case["scenes"], contracts) for trial in trials]
            summary[name] = {
                "cold": metrics[0],
                "measured": {key: summarize([m[key] for m in metrics[4:]]) for key in metrics[0]},
            }
        except (AttributeError, KeyError, TypeError, ValueError, OverflowError) as error:
            raise ValueError(f"{name}: {error}") from error
    return {"status": "coverage-validated", "scope": report["scope"], "releaseGate": "not-evaluated",
            "cases": summary}


def main():
    if len(sys.argv) != 2:
        raise SystemExit(f"usage: {sys.argv[0]} REPORT.json")
    try:
        raw = Path(sys.argv[1]).read_text(encoding="utf-8")
        if raw.lstrip().startswith('{"event":'):
            raise ValueError("expected baseline JSON; capability probe JSONL is separate")
        report = json.loads(raw)
        print(json.dumps(validate(report), indent=2))
    except (OSError, KeyError, TypeError, ValueError, OverflowError) as error:
        print(f"M5.00 validation failed: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
