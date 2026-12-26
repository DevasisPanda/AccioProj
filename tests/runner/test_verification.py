import argparse
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import verification as verifier


class VerificationTests(unittest.TestCase):
    def test_registry_matches_documentation(self):
        registry = verifier.ROOT / "tests" / "README.md"
        for gate in verifier.GATES:
            self.assertIn(f"| {gate} |", registry.read_text(encoding="utf-8"))
        self.assertEqual(36, len(verifier.GATES))

    def test_selection_deduplicates_and_resolves_step(self):
        args = verifier.parser().parse_args(["--gate", "WS-2", "--gate", "WS-2"])
        self.assertEqual(["WS-2"], verifier.select_gates(args, verifier.ROOT))
        args = verifier.parser().parse_args(["--step", "01"])
        self.assertEqual(["DB-1", "SCORE-1", "SCORE-2"], verifier.select_gates(args, verifier.ROOT))

    def test_unknown_gate_is_usage_error(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as error:
            verifier.parser().parse_args(["--gate", "UNKNOWN"])
        self.assertEqual(2, error.exception.code)

    def test_origin_validation(self):
        self.assertEqual("https://example.org", verifier.validate_origin("https://example.org/", True))
        self.assertEqual("http://localhost:3000", verifier.validate_origin("http://localhost:3000", False))
        for origin in ("http://example.org", "https://user:pass@example.org", "https://example.org/path",
                       "https://example.org/?query=1", "https://example.org/#x"):
            with self.subTest(origin=origin), self.assertRaises(ValueError):
                verifier.validate_origin(origin, True)
        with self.assertRaises(ValueError):
            verifier.validate_origin("https://example.org", False)

    def test_release_has_no_selector_and_scale_rejects_unrelated_gate(self):
        for arguments in (["--profile", "release", "--gate", "WS-2"],
                          ["--profile", "scale", "--gate", "AUTH-1"]):
            with self.assertRaises(ValueError):
                verifier.select_gates(verifier.parser().parse_args(arguments), verifier.ROOT)

    def test_no_tests_or_skipped_tests_are_incomplete(self):
        self.assertEqual("inconclusive", verifier.evaluate_assertions([])[0])
        self.assertEqual("inconclusive", verifier.evaluate_assertions([{"status": "skipped"}])[0])
        self.assertEqual("pass", verifier.evaluate_assertions([{"status": "passed"}])[0])
        self.assertEqual("fail", verifier.evaluate_assertions([{"status": "failed"}])[0])

    def test_report_requires_structured_assertions(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            path.write_text(json.dumps({"testResults": [{"name": "score.test.ts", "assertionResults": [
                {"fullName": "SCORE-1 prefix", "status": "passed", "failureMessages": ["secret detail"]}
            ]}]}), encoding="utf-8")
            assertions = verifier.collect_vitest(path)
            self.assertEqual([{"file": "score.test.ts", "name": "SCORE-1 prefix", "status": "passed"}], assertions)
            path.write_text("{}", encoding="utf-8")
            with self.assertRaises(KeyError):
                verifier.collect_vitest(path)

    def test_redaction_and_arguments_are_data(self):
        secret = "key-fake-secret-value"
        output = verifier.sanitize(
            f"secret={secret} Bearer fake-credential postgres://user:pass@localhost/db",
            {"API_KEY": secret},
        )
        self.assertNotIn(secret, output)
        self.assertNotIn("fake-credential", output)
        self.assertNotIn("user:pass", output)
        code, output, _ = verifier.execute(
            [sys.executable, "-c", "import sys; print(sys.argv[1])", "plain && echo not-a-shell"],
            5, dict(os.environ), verifier.ROOT,
        )
        self.assertEqual(0, code)
        self.assertIn("plain && echo not-a-shell", output)

    def test_timeout(self):
        code, _, _ = verifier.execute([sys.executable, "-c", "import time; time.sleep(15)"],
                                       0.1, dict(os.environ), verifier.ROOT)
        self.assertEqual(124, code)

    def test_result_precedence(self):
        pass_result = verifier.GateResult("BASE-1", "00", "unit", "local", "pass")
        missing = verifier.GateResult("WS-2", "04", "contract", "local")
        failed = verifier.GateResult("WS-3", "04", "contract", "local", "fail")
        self.assertEqual(0, verifier.calculate_exit([pass_result]))
        self.assertEqual(3, verifier.calculate_exit([pass_result, missing]))
        self.assertEqual(1, verifier.calculate_exit([missing, failed]))
        self.assertEqual(4, verifier.calculate_exit([failed], runner_fault=True))

    def test_list_has_no_artifacts(self):
        with tempfile.TemporaryDirectory() as directory, contextlib.redirect_stdout(io.StringIO()) as captured:
            output = Path(directory) / "not-created"
            self.assertEqual(0, verifier.main(["--list", "--out", str(output)]))
            self.assertFalse(output.exists())
            self.assertIn("WS-2", captured.getvalue())

    def test_missing_npm_returns_prerequisite_error(self):
        with patch.object(verifier, "npm_prefix", return_value=None), contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(2, verifier.main(["--step", "00"]))

    def test_load_oracle_rejects_missing_duplicates_single_slow_and_negative_samples(self):
        expected = {(str(client), seq) for client in range(50) for seq in range(2)}
        samples = [{"clientId": str(client), "seq": seq, "serverTimestamp": 1000,
                    "receivedAtMs": 1050} for client in range(50) for seq in range(2)]
        self.assertEqual("pass", verifier.assess_load(expected, samples)["status"])
        self.assertEqual("fail", verifier.assess_load(expected, samples[2:])["status"])
        self.assertEqual("fail", verifier.assess_load(expected, [samples[0], *samples[0:-1]])["status"])
        self.assertEqual("fail", verifier.assess_load(expected, [{**samples[0], "receivedAtMs": 2000},
                                                                  *samples[1:]])["status"])
        self.assertEqual("inconclusive", verifier.assess_load(expected, [{**samples[0], "receivedAtMs": 999},
                                                                         *samples[1:]])["status"])

    def test_reconnect_requires_ten_exact_suffixes(self):
        records = [{"clientId": index, "lastApplied": 40, "syncHead": 42,
                    "expectedSeqs": [41, 42], "observedSeqs": [41, 42],
                    "disconnectedAt": 1000, "resumedAt": 16000,
                    "gaps": 0, "duplicates": 0, "outOfOrder": 0} for index in range(41, 51)]
        self.assertTrue(verifier.assess_reconnects(records))
        self.assertFalse(verifier.assess_reconnects(records[:9]))
        self.assertFalse(verifier.assess_reconnects([{**records[0], "resumedAt": 15999}, *records[1:]]))
        self.assertFalse(verifier.assess_reconnects([{**records[0], "clientId": 1}, *records[1:]]))
        del records[0]["resumedAt"]
        self.assertFalse(verifier.assess_reconnects(records))
        records[0]["resumedAt"] = 16000
        records[5]["observedSeqs"] = [42]
        self.assertFalse(verifier.assess_reconnects(records))

    def test_load_window_reconstruction_excludes_only_the_exact_replay_suffix(self):
        report = {"start": 0, "firstEnd": 30, "finalStart": 38, "end": 48}
        deliveries = [{"seq": seq, "matchId": "demo", "serverTimestamp": 1000 + 2000 * seq}
                      for seq in range(1, 49)]
        reconnects = [{"clientId": client, "lastApplied": 30, "syncHead": 38, "disconnectedAt": 1000,
                       "resumedAt": 16000, "expectedSeqs": list(range(31, 39)), "observedSeqs": list(range(31, 39)),
                       "gaps": 0, "duplicates": 0, "outOfOrder": 0} for client in range(41, 51)]
        expected = verifier.expected_live_matrix(report, deliveries, reconnects)
        self.assertEqual(2320, len(expected))
        self.assertIn(("40", 38), expected)
        self.assertNotIn(("41", 38), expected)
        self.assertIn(("41", 39), expected)
        with self.assertRaises(ValueError):
            verifier.expected_live_matrix({**report, "firstEnd": 29}, deliveries, reconnects)
        with self.assertRaises(ValueError):
            verifier.expected_live_matrix(report, deliveries[1:], reconnects)

    def test_cadence_requires_sixty_seconds_with_each_delivery_gap_bounded(self):
        report = {"start": 30, "end": 61}
        balls = [{"matchId": "demo", "seq": seq, "serverTimestamp": 2000 * seq} for seq in range(31, 62)]
        self.assertTrue(verifier.assess_cadence(report, balls))
        self.assertFalse(verifier.assess_cadence({"start": 30, "end": 60}, balls[:-1]))
        balls[5]["serverTimestamp"] += 1001
        self.assertFalse(verifier.assess_cadence(report, balls))
        balls[5]["serverTimestamp"] -= 1001
        balls[5]["seq"] += 1
        self.assertFalse(verifier.assess_cadence(report, balls))

    def test_release_evidence_rejects_stale_revision_and_local_cannot_certify_live(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            (path / "test.log").write_text("sanitized result", encoding="utf-8")
            report = {
                "schemaVersion": 1, "revision": "candidate-revision", "profile": "local",
                "target": "http://localhost:3000", "startedAt": verifier.now(), "finishedAt": verifier.now(),
                "gates": [{"id": "LOAD-1", "status": "pass", "failed": 0, "skipped": 0,
                           "casesExpected": 1, "casesObserved": 1, "evidencePaths": ["test.log"]}],
            }
            output = path / "report.json"
            output.write_text(json.dumps(report), encoding="utf-8")
            accepted = verifier.prior_evidence(path, "candidate-revision", "https://candidate.example")
            self.assertIn(("local", "LOAD-1"), accepted)
            self.assertNotIn(("live", "LOAD-1"), accepted)
            self.assertEqual({}, verifier.prior_evidence(path, "different-revision", "https://candidate.example"))
            self.assertEqual({}, verifier.prior_evidence(path, "candidate-revision+dirty", "https://candidate.example"))
            report["profile"] = "live"
            output.write_text(json.dumps(report), encoding="utf-8")
            self.assertEqual({}, verifier.prior_evidence(path, "candidate-revision", "https://candidate.example"))

    def test_playwright_report_counts_actual_results_and_disallows_flaky(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "playwright.json"
            path.write_text(json.dumps({"suites": [{"title": "UI", "specs": [
                {"title": "UI-1 page", "file": "ui.spec.ts", "tests": [
                    {"status": "expected", "results": [{"status": "passed"}]},
                    {"status": "flaky", "results": [{"status": "failed"}, {"status": "passed"}]},
                    {"status": "skipped", "results": []},
                ]}
            ]}]}), encoding="utf-8")
            results = verifier.collect_playwright(path)
            self.assertEqual(["passed", "failed", "pending"], [entry["status"] for entry in results])

    def test_voice_and_push_require_browser_checks_and_device_review(self):
        args = verifier.parser().parse_args(["--profile", "release"])
        gates = ("BONUS-2", "BONUS-3")
        results = [verifier.GateResult(gate, "09" if gate == "REL-1" else "08", "evidence", "release")
                   for gate in (*gates, "REL-1")]
        for profile, missing in (("local", "manual"), ("manual", "local")):
            reports = {(profile, gate): Path(f"{gate}.json") for gate in gates}
            with patch.object(verifier, "prior_evidence", return_value=reports):
                verifier.evaluate_release(args, "test-revision", "https://candidate.example", results)
            for gate in results[:2]:
                self.assertEqual("inconclusive", gate.status)
                self.assertIn(missing, gate.reason)
        complete = {(profile, gate): Path(f"{gate}.json") for profile in ("local", "manual") for gate in gates}
        with patch.object(verifier, "prior_evidence", return_value=complete):
            verifier.evaluate_release(args, "test-revision", "https://candidate.example", results)
        self.assertEqual(["pass", "pass", "inconclusive"], [gate.status for gate in results])

    def test_scale_and_public_smoke_evidence_are_required_for_release(self):
        args = verifier.parser().parse_args(["--profile", "release"])
        results = [verifier.GateResult(gate, "09", "", "release") for gate in ("HTTP-3", "SCALE-1", "REL-1")]
        local = {("local", gate): Path(f"{gate}.json") for gate in ("HTTP-3", "SCALE-1")}
        with patch.object(verifier, "prior_evidence", return_value=local):
            verifier.evaluate_release(args, "test-revision", "https://candidate.example", results)
        self.assertEqual(["inconclusive"] * 3, [result.status for result in results])
        automated = {
            **local, ("live", "HTTP-3"): Path("live.json"), ("scale", "SCALE-1"): Path("scale.json"),
        }
        with patch.object(verifier, "prior_evidence", return_value=automated):
            verifier.evaluate_release(args, "test-revision", "https://candidate.example", results)
        self.assertEqual(["pass", "pass", "inconclusive"], [result.status for result in results])
        with patch.object(verifier, "prior_evidence", return_value={**automated, ("manual", "REL-1"): Path("manual-review.json")}):
            verifier.evaluate_release(args, "test-revision", "https://candidate.example", results)
        self.assertEqual(["pass"] * 3, [result.status for result in results])

    def test_public_smoke_checks_only_authorized_read_routes(self):
        args = verifier.parser().parse_args(["--profile", "live"])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            result = verifier.GateResult("HTTP-3", "09", "", "live")
            with patch.object(verifier, "public_get", side_effect=[
                {"status": "ok"}, [{"id": "demo", "status": "live", "latestSeq": 4}],
                {"balls": [{"seq": 4, "matchId": "demo", "serverTimestamp": 1000}]}, [],
            ]) as get:
                verifier.run_public_smoke(args, path, result, "https://candidate.example")
            self.assertEqual("pass", result.status)
            self.assertEqual(4, result.casesObserved)
            self.assertEqual(["/api/health", "/api/matches", "/api/matches/demo/balls?since=3",
                              "/api/matches/demo/leaderboard"], [call.args[1] for call in get.call_args_list])
            with patch.object(verifier, "public_get", side_effect=[
                {"status": "ok"}, [{"id": "demo", "status": "live", "latestSeq": 4}],
                {"balls": [{"seq": 5, "matchId": "demo", "serverTimestamp": 1000}]},
            ]):
                verifier.run_public_smoke(args, path, result, "https://candidate.example")
            self.assertEqual("fail", result.status)
            self.assertIn("H05", result.reason)

    def test_list_reports_realtime_for_load_gates_only_when_harness_exists(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with contextlib.redirect_stdout(io.StringIO()) as absent_out:
                self.assertEqual(0, verifier.main(["--list"], root=root))
            absent_lines = dict(
                (line.split()[1], line.split()[2])
                for line in absent_out.getvalue().splitlines()
                if line.strip()
            )
            self.assertEqual("planned", absent_lines["LOAD-1"])
            self.assertEqual("planned", absent_lines["LOAD-2"])

            harness = root / "tests" / "realtime" / "load.ts"
            harness.parent.mkdir(parents=True)
            harness.write_text("// harness placeholder\n", encoding="utf-8")
            with contextlib.redirect_stdout(io.StringIO()) as present_out:
                self.assertEqual(0, verifier.main(["--list"], root=root))
            present_lines = dict(
                (line.split()[1], line.split()[2])
                for line in present_out.getvalue().splitlines()
                if line.strip()
            )
            self.assertEqual("realtime", present_lines["LOAD-1"])
            self.assertEqual("realtime", present_lines["LOAD-2"])

    def test_blocked_status_and_exit_code_propagation(self):
        passed = verifier.GateResult("BASE-1", "00", "unit", "local", "pass")
        blocked = verifier.GateResult("LOAD-1", "04", "realtime", "scale", "blocked")
        failed = verifier.GateResult("LOAD-2", "04", "realtime", "scale", "fail")
        self.assertEqual(3, verifier.calculate_exit([passed, blocked]))
        self.assertEqual(1, verifier.calculate_exit([blocked, failed]))
        self.assertEqual(4, verifier.calculate_exit([blocked], runner_fault=True))

        args = verifier.parser().parse_args(["--profile", "scale", "--gate", "LOAD-1"])
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            harness = root / "tests" / "realtime" / "load.ts"
            harness.parent.mkdir(parents=True)
            harness.write_text("// harness\n", encoding="utf-8")
            result_dir = root / "out"
            result_dir.mkdir()
            results = [verifier.GateResult("LOAD-1", "04", "", "scale")]
            self.assertFalse(verifier.run_realtime(args, root, result_dir, results, ["npm"], {}))
            self.assertEqual("blocked", results[0].status)
            self.assertEqual(3, verifier.calculate_exit(results))

    def test_scale_identity_requires_two_distinct_websocket_backends(self):
        upstreams_ok = {
            "upstreams": [
                {"origin": "http://127.0.0.1:3000", "initialClients": 25, "finalClients": 25},
                {"origin": "http://127.0.0.1:3001", "initialClients": 25, "finalClients": 25},
            ],
            "changedUpstreams": 10,
        }
        # Two origins without backend IDs must NOT pass as proven multi-instance evidence.
        ok_absent, reason_absent = verifier.assess_scale_identity({
            **upstreams_ok,
            "instanceHeaderExposed": False,
            "backendInstances": [],
            "changedBackendInstances": 0,
        })
        self.assertFalse(ok_absent)
        self.assertIn("Origin-only", reason_absent)

        ok_missing_list, _ = verifier.assess_scale_identity(upstreams_ok)
        self.assertFalse(ok_missing_list)

        # Two verified WebSocket backend identities pass.
        both_ok = {
            **upstreams_ok,
            "instanceHeaderExposed": True,
            "backendInstances": [
                {"id": "api-a", "initialClients": 25, "finalClients": 25},
                {"id": "api-b", "initialClients": 25, "finalClients": 25},
            ],
            "changedBackendInstances": 10,
        }
        self.assertTrue(verifier.assess_scale_identity(both_ok)[0])

        # Both origins resolving to a single backend instance must fail verification.
        same_backend = {
            **upstreams_ok,
            "instanceHeaderExposed": True,
            "backendInstances": [{"id": "api-a", "initialClients": 50, "finalClients": 50}],
            "changedBackendInstances": 0,
        }
        ok_same, reason_same = verifier.assess_scale_identity(same_backend)
        self.assertFalse(ok_same)
        self.assertIn("single backend instance", reason_same)

        # Header exposed on HTTP only (empty WS backendInstances) must fail.
        empty_ws = {**upstreams_ok, "instanceHeaderExposed": True, "backendInstances": [], "changedBackendInstances": 0}
        self.assertFalse(verifier.assess_scale_identity(empty_ws)[0])

        # Partial missing WS IDs must fail even if summary claims 2 backends.
        partial_ws = {**both_ok, "clients": [{"id": 1, "backendInstances": [None, "api-b"]}]}
        self.assertFalse(verifier.assess_scale_identity(partial_ws)[0])

    def test_unbound_test_files_detection_and_shared_process_failure_attribution(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "package.json").write_text("{}", encoding="utf-8")
            unit_dir = root / "tests" / "unit"
            unit_dir.mkdir(parents=True)
            bound = unit_dir / "sample.test.ts"
            bound.write_text("it('AI-1 ok', () => {}); it('AI-5 ok', () => {});\n", encoding="utf-8")
            unbound = unit_dir / "orphan.test.ts"
            unbound.write_text("it('no gate marker here', () => {});\n", encoding="utf-8")
            self.assertEqual([unbound], verifier.unbound_test_files(root))

            # Fake vitest cli presence
            cli = root / "node_modules" / "vitest" / "vitest.mjs"
            cli.parent.mkdir(parents=True)
            cli.write_text("// fake\n", encoding="utf-8")

            # Case 1: Two gates share one process; AI-1 passes, AI-5 fails assertion -> AI-1 inconclusive, AI-5 fail, exit 1
            out1 = root / "out1"
            out1.mkdir()
            def fake_exec_one(cmd, timeout, env, cwd):
                raw_path = Path(next(part.split("=", 1)[1] for part in cmd if part.startswith("--outputFile=")))
                raw_path.write_text(json.dumps({"testResults": [{"name": str(bound), "assertionResults": [
                    {"fullName": "AI-1 ok", "status": "passed"},
                    {"fullName": "AI-5 ok", "status": "failed"},
                ]}]}), encoding="utf-8")
                return 1, "sanitized output", 10

            args = verifier.parser().parse_args(["--gate", "AI-1", "--gate", "AI-5"])
            results1 = [verifier.GateResult("AI-1", "07", "", "local"), verifier.GateResult("AI-5", "07", "", "local")]
            with patch.object(verifier, "execute", side_effect=fake_exec_one):
                fault, unattrib = verifier.run_checks(args, root, out1, results1, ["npm"], dict(os.environ))
            self.assertFalse(fault)
            self.assertFalse(unattrib)
            self.assertEqual("inconclusive", results1[0].status)
            self.assertEqual(0, results1[0].failed)
            self.assertEqual("fail", results1[1].status)
            self.assertEqual(1, results1[1].failed)
            self.assertEqual(1, verifier.calculate_exit(results1, fault, unattrib))

            # Case 2: Shared hook/teardown fails with zero failed assertions -> both inconclusive, unattributed=True, exit 1
            out2 = root / "out2"
            out2.mkdir()
            def fake_exec_hook(cmd, timeout, env, cwd):
                raw_path = Path(next(part.split("=", 1)[1] for part in cmd if part.startswith("--outputFile=")))
                raw_path.write_text(json.dumps({"testResults": [{"name": str(bound), "assertionResults": [
                    {"fullName": "AI-1 ok", "status": "passed"},
                    {"fullName": "AI-5 ok", "status": "passed"},
                ]}]}), encoding="utf-8")
                return 1, "hook failure", 10

            results2 = [verifier.GateResult("AI-1", "07", "", "local"), verifier.GateResult("AI-5", "07", "", "local")]
            with patch.object(verifier, "execute", side_effect=fake_exec_hook):
                fault, unattrib = verifier.run_checks(args, root, out2, results2, ["npm"], dict(os.environ))
            self.assertFalse(fault)
            self.assertTrue(unattrib)
            self.assertEqual(["inconclusive", "inconclusive"], [r.status for r in results2])
            self.assertIn("hook", results2[0].reason)
            self.assertEqual(1, verifier.calculate_exit(results2, fault, unattrib))

            # Case 3: Skipped case -> inconclusive, exit 3
            out3 = root / "out3"
            out3.mkdir()
            def fake_exec_skip(cmd, timeout, env, cwd):
                raw_path = Path(next(part.split("=", 1)[1] for part in cmd if part.startswith("--outputFile=")))
                raw_path.write_text(json.dumps({"testResults": [{"name": str(bound), "assertionResults": [
                    {"fullName": "AI-1 ok", "status": "skipped"},
                    {"fullName": "AI-5 ok", "status": "passed"},
                ]}]}), encoding="utf-8")
                return 0, "ok", 10

            results3 = [verifier.GateResult("AI-1", "07", "", "local"), verifier.GateResult("AI-5", "07", "", "local")]
            with patch.object(verifier, "execute", side_effect=fake_exec_skip):
                fault, unattrib = verifier.run_checks(args, root, out3, results3, ["npm"], dict(os.environ))
            self.assertEqual(["inconclusive", "pass"], [r.status for r in results3])
            self.assertEqual(3, verifier.calculate_exit(results3, fault, unattrib))

            # Case 4: Malformed report with nonzero exit -> fault=True, exit 4
            out4 = root / "out4"
            out4.mkdir()
            def fake_exec_bad(cmd, timeout, env, cwd):
                raw_path = Path(next(part.split("=", 1)[1] for part in cmd if part.startswith("--outputFile=")))
                raw_path.write_text("{not-json", encoding="utf-8")
                return 1, "bad", 10

            results4 = [verifier.GateResult("AI-1", "07", "", "local"), verifier.GateResult("AI-5", "07", "", "local")]
            with patch.object(verifier, "execute", side_effect=fake_exec_bad):
                fault, unattrib = verifier.run_checks(args, root, out4, results4, ["npm"], dict(os.environ))
            self.assertTrue(fault)
            self.assertEqual(["inconclusive", "inconclusive"], [r.status for r in results4])
            self.assertEqual(4, verifier.calculate_exit(results4, fault, unattrib))


if __name__ == "__main__":
    unittest.main()
