# SPDX-License-Identifier: MPL-2.0
from copy import deepcopy
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("m500-baseline-validate.py")
spec = importlib.util.spec_from_file_location("validator", SCRIPT)
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)


def fixture_report():
    sha = "a" * 64
    report = {"schema": 1, "scope": "synthetic", "bundleSha256": sha,
              "sourceManifestSha256": sha, "cases": {}}
    for name, contracts in validator.CASES.items():
        scenes = {}
        outputs = {}
        for scene, (width, height, audio, *checks) in contracts.items():
            size = [width or 1280, height or 720]
            scenes[scene] = {"size": size, "audio": bool(audio), "fps": [30, 1],
                             "range": [10, 12], "oracleSha256": sha}
            outputs[scene] = {
                "size": size, "container": "mp4", "videoCodec": "h264",
                "audioCodec": "aac" if audio else None, "decodedPtsSeconds": [0, 1 / 30],
                "videoEndSeconds": 2 / 30, "outputSha256": sha, "decodedEvidenceSha256": sha,
                "checks": dict.fromkeys(checks, True),
            }
            if audio:
                outputs[scene].update(aacPacketExtentSeconds=[-.02, .08], decodedAudioExtentSeconds=[0, .08])
        trials = []
        for i, phase in enumerate(validator.PHASES + ["measured"] * 10):
            wall = 100 + i
            def process(pid, role, rss):
                return {"pid": pid, "role": role, "rssKiB": rss}
            trials.append({
                "phase": phase, "status": "complete", "outputs": deepcopy(outputs),
                "wallMs": wall, "cpuSeconds": .032,
                "spansMs": {key: [[0, wall - 1]] for key in validator.SPANS},
                "rss": [
                    {"atMs": 0, "processes": [process(1, "host", 4_000), process(2, "web-content", 2_500)]},
                    {"atMs": wall, "processes": [process(1, "host", 3_000), process(2, "web-content", 3_000)]},
                ],
            })
        report["cases"][name] = {"scenes": scenes, "trials": trials, "fixtureSha256": sha}
    return report


class CoverageTest(unittest.TestCase):
    def setUp(self):
        self.report = fixture_report()
        self.sample = self.report["cases"]["overlay-aac"]["trials"][0]

    def test_complete_report_derives_metrics_without_promoting_gate(self):
        result = validator.validate(self.report)
        self.assertEqual(result["releaseGate"], "not-evaluated")
        summary = result["cases"]["overlay-aac"]
        self.assertEqual(summary["cold"]["peakRssKiB"], 6500)
        self.assertEqual(summary["measured"]["wallMs"],
                         {"min": 104, "median": 108.5, "p95": 113, "max": 113})

    def test_each_workload_rejects_a_failed_decoded_content_check(self):
        for case, scenes in validator.CASES.items():
            for scene, (_, _, _, check, *_) in scenes.items():
                with self.subTest(case=case, scene=scene):
                    report = deepcopy(self.report)
                    report["cases"][case]["trials"][0]["outputs"][scene]["checks"][check] = False
                    with self.assertRaisesRegex(ValueError, rf"{case}.*content oracle"):
                        validator.validate(report)

    def test_missing_case(self):
        del self.report["cases"]["many-layers"]
        with self.assertRaisesRegex(ValueError, "seven"):
            validator.validate(self.report)

    def test_missing_warmup(self):
        del self.report["cases"]["overlay-aac"]["trials"][1]
        with self.assertRaisesRegex(ValueError, "three warmups"):
            validator.validate(self.report)

    def test_failed_cold_sample_blocks_case(self):
        self.sample["status"] = "failed"
        with self.assertRaisesRegex(ValueError, "incomplete sample"):
            validator.validate(self.report)

    def test_negative_html_control_is_required(self):
        self.report["cases"]["html-fallback"]["trials"][0]["outputs"]["control"]["checks"]["html-region-absent"] = False
        with self.assertRaisesRegex(ValueError, "html-fallback.*content oracle"):
            validator.validate(self.report)

    def test_html_arms_require_matching_settings(self):
        self.report["cases"]["html-fallback"]["scenes"]["control"]["fps"] = [25, 1]
        with self.assertRaisesRegex(ValueError, "matching export settings"):
            validator.validate(self.report)

    def test_whygrain_scene_boundary_requires_both_outputs(self):
        del self.report["cases"]["whygrain-proxy"]["trials"][0]["outputs"]["outro"]
        with self.assertRaisesRegex(ValueError, "whygrain-proxy.*scene outputs"):
            validator.validate(self.report)

    def test_cli_rejects_aac_packet_drift(self):
        self.sample["outputs"]["scene"]["aacPacketExtentSeconds"][1] += .1
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "report.json"
            file.write_text(json.dumps(self.report))
            result = subprocess.run([sys.executable, str(SCRIPT), str(file)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("A/V drift", result.stderr)

    def test_cli_accepts_fixture_and_rejects_capability_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / "report.json"
            file.write_text(json.dumps(self.report))
            args = [sys.executable, str(SCRIPT), str(file)]
            result = subprocess.run(args, capture_output=True, text=True, check=True)
            self.assertEqual(json.loads(result.stdout), validator.validate(self.report))
            file.write_text('{"event": "manifest"}\n{"event": "capability-gate-passed"}\n')
            result = subprocess.run(args, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stdout, "")
            self.assertIn("capability probe JSONL is separate", result.stderr)

    def test_decoded_aac_drift_rejects_archived_excess(self):
        self.sample["outputs"]["scene"]["decodedAudioExtentSeconds"][1] = 2 / 30 + .069333
        with self.assertRaisesRegex(ValueError, "decodedAudioExtentSeconds: A/V drift"):
            validator.validate(self.report)

    def test_rss_host_must_be_stable(self):
        self.sample["rss"][1]["processes"][0]["pid"] = 3
        with self.assertRaisesRegex(ValueError, "RSS host changed"):
            validator.validate(self.report)

    def test_repeated_decoded_timestamp(self):
        self.sample["outputs"]["scene"]["decodedPtsSeconds"] = [0, 0]
        with self.assertRaisesRegex(ValueError, "PTS mismatch"):
            validator.validate(self.report)

    def test_missing_web_content_attribution(self):
        for entry in self.sample["rss"]:
            entry["processes"].pop()
        with self.assertRaisesRegex(ValueError, "no attributable WebKit"):
            validator.validate(self.report)

    def test_duplicate_process_id_cannot_inflate_rss(self):
        self.sample["rss"][0]["processes"].append(self.sample["rss"][0]["processes"][0])
        with self.assertRaisesRegex(ValueError, "duplicate RSS process"):
            validator.validate(self.report)

    def test_stage_timing_outside_wall(self):
        self.sample["spansMs"]["video-submit-wait"] = [[0, 101]]
        with self.assertRaisesRegex(ValueError, "outside wall"):
            validator.validate(self.report)


if __name__ == "__main__":
    unittest.main()
