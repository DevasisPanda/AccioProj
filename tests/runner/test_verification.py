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
                    "expectedSeqs": [41, 42], "observedSeqs": [41, 42]} for index in range(10)]
        self.assertTrue(verifier.assess_reconnects(records))
        self.assertFalse(verifier.assess_reconnects(records[:9]))
        records[5]["observedSeqs"] = [42]
        self.assertFalse(verifier.assess_reconnects(records))


if __name__ == "__main__":
    unittest.main()
