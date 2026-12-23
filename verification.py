"""Run the staged Krikbuzz verification checks and save auditable reports."""

from __future__ import annotations

import argparse
import csv
import json
import math
import os
import re
import shutil
import signal
import subprocess
import sys
import time
import uuid
from collections import Counter
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit


ROOT = Path(__file__).resolve().parent
STAGES = {
    "00": ("BASE-1",),
    "01": ("DB-1", "SCORE-1", "SCORE-2"),
    "02": ("DB-1", "HTTP-1", "AUTH-1", "AUTH-2"),
    "03": ("SIM-1", "SIM-2", "HTTP-2"),
    "04": ("WS-1", "WS-2", "WS-3", "SCALE-1", "LOAD-1", "LOAD-2"),
    "05": ("PRED-1", "PRED-2", "PRED-3", "SCALE-1"),
    "06": ("CHAT-1", "CHAT-2", "CHAT-3", "SCALE-1"),
    "07": ("AI-1", "AI-2", "AI-3", "AI-4", "AI-5", "SCALE-1", "LOAD-1", "LOAD-2"),
    "08": ("UI-1", "UI-2", "UI-3", "BONUS-1", "BONUS-2", "BONUS-3"),
    "09": ("HTTP-3", "RUN-1", "REL-1", "DB-1", "SCALE-1", "LOAD-1", "LOAD-2",
           "AI-4", "BONUS-1", "BONUS-2", "BONUS-3"),
}
GATES = tuple(dict.fromkeys(gate for gates in STAGES.values() for gate in gates))
SUITES = {
    "unit": "test:unit",
    "integration": "test:integration",
    "contract": "test:contract",
    "providers": "test:providers",
}
LIVE_GATES = ("HTTP-3", "LOAD-1", "LOAD-2")
SCALE_GATES = ("SCALE-1", "LOAD-1", "LOAD-2", "CHAT-1")
BASE_FILES = ("tests/unit/contracts.test.ts", "tests/unit/config.test.ts")
SECRET_ENV = re.compile(r"SECRET|PASSWORD|TOKEN|API_KEY|DATABASE_URL|REDIS_URL|PRIVATE_KEY", re.I)


@dataclass
class GateResult:
    id: str
    step: str
    suite: str
    environment: str
    status: str = "not_run"
    casesExpected: int = 0
    casesObserved: int = 0
    failed: int = 0
    skipped: int = 0
    durationMs: int = 0
    evidencePaths: list[str] | None = None
    reason: str = ""


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def first_step(gate: str) -> str:
    return next(step for step, gates in STAGES.items() if gate in gates)


def marker(gate: str) -> str:
    return rf"(?<![A-Z0-9-]){re.escape(gate)}(?![A-Z0-9-])"


def validate_origin(value: str, public: bool) -> str:
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError as exc:
        raise ValueError("Malformed server origin") from exc
    if (
        parsed.scheme not in ("http", "https")
        or not parsed.hostname
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or any(character.isspace() for character in value)
        or port == 0
    ):
        raise ValueError("Use an HTTP(S) origin without credentials, path, query or fragment")
    if public and parsed.scheme != "https":
        raise ValueError("Public verification requires HTTPS")
    if not public and parsed.hostname not in ("localhost", "127.0.0.1", "::1"):
        raise ValueError("Local verification requires a loopback origin")
    return value.rstrip("/")


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(description=__doc__)
    selection = result.add_mutually_exclusive_group()
    selection.add_argument("--step", choices=STAGES)
    selection.add_argument("--gate", action="append", choices=GATES)
    selection.add_argument("--list", action="store_true")
    result.add_argument("--profile", choices=("local", "scale", "live", "release"), default="local")
    result.add_argument("--base-url")
    result.add_argument("--out", type=Path, default=ROOT / "artifacts" / "verification")
    result.add_argument("--timeout", type=float, default=300)
    result.add_argument("--fail-fast", action="store_true")
    result.add_argument("--evidence", type=Path)
    return result


def test_files(root: Path, suite: str) -> list[Path]:
    folder = root / "tests" / suite
    return sorted(set(folder.rglob("*.test.ts")) | set(folder.rglob("*.spec.ts")))


def available_bindings(root: Path, gate: str) -> dict[str, list[Path]]:
    """Find named tests. A marker in source alone never passes a gate."""
    result = {}
    for suite in SUITES:
        selected = [
            path for path in test_files(root, suite)
            if re.search(marker(gate), path.read_text(encoding="utf-8"))
        ]
        if selected:
            result[suite] = selected
    return result


def select_gates(args: argparse.Namespace, root: Path) -> list[str]:
    if args.profile == "release":
        if args.step or args.gate:
            raise ValueError("Release selects all gates")
        return list(GATES)
    if args.step:
        selected = list(STAGES[args.step])
    elif args.gate:
        selected = list(dict.fromkeys(args.gate))
    elif args.profile == "live":
        selected = list(LIVE_GATES)
    elif args.profile == "scale":
        selected = list(SCALE_GATES)
    else:
        selected = [gate for gate in GATES if gate == "BASE-1" or available_bindings(root, gate)]
    if args.profile in ("live", "scale"):
        allowed = LIVE_GATES if args.profile == "live" else SCALE_GATES
        if any(gate not in allowed for gate in selected):
            raise ValueError("A selected gate requires a different verification profile")
    return selected


def npm_prefix() -> list[str] | None:
    node = shutil.which("node")
    npm = shutil.which("npm")
    if not npm:
        return None
    if os.name == "nt" and node:
        # Resolve the JavaScript launcher so no untrusted argument reaches cmd.exe.
        candidates = [
            Path(npm).parent / "node_modules" / "npm" / "bin" / "npm-cli.js",
            Path(node).parent / "node_modules" / "npm" / "bin" / "npm-cli.js",
        ]
        for candidate in candidates:
            if candidate.is_file():
                return [node, str(candidate)]
        return None
    return [npm]


def sanitize(text: str, environment: dict[str, str]) -> str:
    secrets = sorted(
        {value for key, value in environment.items() if SECRET_ENV.search(key) and len(value) >= 4},
        key=len,
        reverse=True,
    )
    # dotenv files are never printed, but children may read them independently.
    for filename in (".env", ".env.test"):
        path = ROOT / filename
        if path.is_file():
            for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
                key, sep, value = line.partition("=")
                value = value.strip().strip("\"'")
                if sep and SECRET_ENV.search(key) and len(value) >= 4:
                    secrets.append(value)
    for secret in sorted(set(secrets), key=len, reverse=True):
        text = text.replace(secret, "[redacted]")
    text = re.sub(r"(?i)\bBearer\s+[^\s\"']+", "Bearer [redacted]", text)
    text = re.sub(r"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b", "[redacted]", text)
    text = re.sub(r"(?i)\b(?:postgres(?:ql)?|redis|rediss)://[^\s\"']+", "[redacted-url]", text)
    text = re.sub(r"(?i)(\"?(?:password|token|api[_-]?key|authorization|endpoint|message|prompt|text)\"?\s*[:=]\s*)"
                  r"(\"[^\"]*\"|'[^']*'|\S+)", r"\1[redacted]", text)
    return text


def terminate(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"], capture_output=True, check=False)
    else:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    if process.poll() is None:
        process.kill()


def execute(command: list[str], timeout: float, environment: dict[str, str], root: Path) -> tuple[int, str, int]:
    started = time.monotonic()
    process = subprocess.Popen(command, cwd=root, env=environment, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, start_new_session=os.name != "nt")
    try:
        data, _ = process.communicate(timeout=timeout)
        code = process.returncode
    except subprocess.TimeoutExpired:
        terminate(process)
        data, _ = process.communicate()
        code = 124
    except KeyboardInterrupt:
        terminate(process)
        process.communicate()
        raise
    return code, sanitize(data.decode("utf-8", errors="replace"), environment), round((time.monotonic() - started) * 1000)


def collect_vitest(path: Path) -> list[dict]:
    """Use Vitest's structured assertion results independent of console output."""
    report = json.loads(path.read_text(encoding="utf-8"))
    files = report["testResults"]
    if not isinstance(files, list):
        raise ValueError("Invalid testResults")
    assertions = []
    for file in files:
        entries = file["assertionResults"]
        if not isinstance(entries, list):
            raise ValueError("Invalid assertionResults")
        for entry in entries:
            if not isinstance(entry.get("fullName"), str) or entry.get("status") not in (
                "passed", "failed", "pending", "skipped", "todo", "disabled"
            ):
                raise ValueError("Invalid assertion record")
            # Discard raw failed assertions and test content from persistent evidence.
            assertions.append({"file": file.get("name", ""), "name": entry["fullName"], "status": entry["status"]})
    return assertions


def evaluate_assertions(entries: list[dict], expected: int = 1) -> tuple[str, int, int, int, str]:
    counts = Counter(entry["status"] for entry in entries)
    observed = counts["passed"] + counts["failed"]
    failed = counts["failed"]
    skipped = len(entries) - observed
    if failed:
        return "fail", observed, failed, skipped, "One or more assertions failed"
    if observed < expected or skipped:
        return "inconclusive", observed, failed, skipped, "Missing or skipped required assertions"
    return "pass", observed, failed, skipped, ""


def assess_load(expected_pairs: set[tuple[str, int]], samples: list[dict]) -> dict:
    """Recompute attendance and latency; expected pairs must come from the independent history oracle."""
    pairs = [(sample["clientId"], sample["seq"]) for sample in samples]
    observed = set(pairs)
    latency = [sample["receivedAtMs"] - sample["serverTimestamp"] for sample in samples]
    clients = {client for client, _ in expected_pairs}
    if not expected_pairs or len(clients) != 50 or not latency:
        return {"status": "inconclusive", "reason": "Missing independent 50-client attendance oracle"}
    invalid = any(not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0 for value in latency)
    if invalid:
        return {"status": "inconclusive", "reason": "Invalid or negative timing sample"}
    maximum = max(latency)
    p99 = sorted(latency)[math.ceil(0.99 * len(latency)) - 1]
    duplicates = len(pairs) - len(observed)
    missing = len(expected_pairs - observed)
    unexpected = len(observed - expected_pairs)
    per_client: dict[str, list[int]] = {}
    for client, seq in pairs:
        per_client.setdefault(client, []).append(seq)
    misordered = any(values != sorted(values) for values in per_client.values())
    return {"status": "fail" if duplicates or missing or unexpected or misordered or maximum >= 1000 else "pass",
            "expectedPairs": len(expected_pairs), "observedPairs": len(pairs), "uniquePairs": len(observed),
            "missingPairs": missing, "duplicatePairs": duplicates, "unexpectedPairs": unexpected,
            "misordered": misordered, "p99Ms": p99, "maxMs": maximum}


def assess_reconnects(records: list[dict]) -> bool:
    if len(records) != 10 or len({row["clientId"] for row in records}) != 10:
        return False
    for row in records:
        expected = list(range(row["lastApplied"] + 1, row["syncHead"] + 1))
        if not expected or row["expectedSeqs"] != expected or row["observedSeqs"] != expected:
            return False
        if row.get("gaps") or row.get("duplicates") or row.get("outOfOrder"):
            return False
        if "resumedAt" in row and row["resumedAt"] - row["disconnectedAt"] < 15_000:
            return False
    return True


def git_revision(root: Path) -> str:
    result = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True, check=False)
    if result.returncode:
        return "uncommitted"
    dirty = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True, check=False)
    return result.stdout.strip() + ("+dirty" if dirty.stdout.strip() else "")


def calculate_exit(results: list[GateResult], runner_fault: bool = False) -> int:
    if runner_fault:
        return 4
    if any(result.status == "fail" for result in results):
        return 1
    if any(result.status != "pass" for result in results):
        return 3
    return 0


def run_realtime(args: argparse.Namespace, root: Path, result_dir: Path,
                 results: list[GateResult], npm: list[str], environment: dict[str, str]) -> bool:
    """Use the independent load client and recompute its attendance and reconnect verdicts."""
    selected = [result for result in results if result.id in ("LOAD-1", "LOAD-2")]
    if not selected:
        return False
    for result in selected:
        result.suite = "realtime"
        result.casesExpected = 1
    if not (root / "tests" / "realtime" / "load.ts").is_file():
        for result in selected:
            result.reason = "Realtime harness has not been implemented"
        return False
    if args.profile == "scale" and not environment.get("BASE_URL"):
        for result in selected:
            result.status, result.reason = "blocked", "Scale profile requires an explicit verified two-node origin"
        return False
    artifact_dir = result_dir / "realtime"
    artifact_dir.mkdir()
    child_environment = {**environment, "VERIFY_REALTIME_OUT": str(artifact_dir),
                         "VERIFICATION_RUN_ID": result_dir.name}
    if args.profile == "local" and not environment.get("BASE_URL"):
        child_environment["VERIFY_START_LOCAL"] = "1"
    else:
        child_environment["VERIFY_START_LOCAL"] = "0"
    code, output, duration = execute(npm + ["run", "test:realtime"], args.timeout, child_environment, root)
    log_path = result_dir / "realtime.log"
    log_path.write_text(output, encoding="utf-8")
    try:
        report = json.loads((artifact_dir / "report.json").read_text(encoding="utf-8"))
        expected = {(str(client), seq) for client, seq in json.loads((artifact_dir / "expected-pairs.json").read_text(encoding="utf-8"))}
        with (artifact_dir / "samples.csv").open(encoding="utf-8", newline="") as source:
            samples = [
                {"clientId": row["clientId"], "seq": int(row["seq"]),
                 "receivedAtMs": int(row["receivedAtMs"]), "serverTimestamp": int(row["serverTimestamp"])}
                for row in csv.DictReader(source)
            ]
        reconnects = json.loads((artifact_dir / "reconnects.json").read_text(encoding="utf-8"))
        load = assess_load(expected, samples)
        replay_passed = assess_reconnects(reconnects)
        if report["runId"] != result_dir.name:
            raise ValueError("Stale load report")
    except (OSError, KeyError, ValueError, TypeError):
        for result in selected:
            result.status = "inconclusive" if code == 0 else "fail"
            result.reason = "Missing or invalid realtime evidence"
            result.durationMs = duration
            result.evidencePaths = [log_path.name]
        return code == 124
    for result in selected:
        status = report.get("gates", {}).get(result.id)
        if result.id == "LOAD-1" and load["status"] != "pass":
            status = load["status"]
        if result.id == "LOAD-2" and not replay_passed:
            status = "fail"
        if status not in ("pass", "fail", "inconclusive"):
            status = "inconclusive"
        result.status = status
        result.casesObserved = 1
        result.failed = int(status == "fail")
        result.durationMs = duration
        result.evidencePaths = ["realtime.log", "realtime/report.json", "realtime/samples.csv",
                                "realtime/reconnects.json", "realtime/expected-pairs.json"]
        result.reason = "" if status == "pass" else "Attendance, reconnect or timing evidence did not meet the gate"
        if args.profile == "scale" and status == "pass" and not environment.get("SCALE_TRANSPORT_EVIDENCE"):
            result.status = "inconclusive"
            result.reason = "Load test passed, but separate two-upstream transport evidence is required"
    return code == 124


def report_results(run_dir: Path, args: argparse.Namespace, started: str, revision: str, results: list[GateResult],
                   exit_code: int, target: str | None) -> None:
    limitations = [f"{result.id}: {result.reason}" for result in results if result.status != "pass"]
    summary = {"schemaVersion": 1, "runId": run_dir.name, "revision": revision, "profile": args.profile,
               "target": target, "startedAt": started, "finishedAt": now(),
               "requestedGates": [result.id for result in results], "status": "pass" if exit_code == 0 else "incomplete",
               "exitCode": exit_code, "gates": [asdict(result) for result in results], "limitations": limitations}
    if exit_code == 1:
        summary["status"] = "fail"
    (run_dir / "report.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    heading = ["# Verification report", "", f"Revision {revision}", f"Profile {args.profile}", "",
               "| Gate | Status | Observed | Failed | Skipped | Reason |",
               "| --- | --- | --- | --- | --- | --- |"]
    for result in results:
        heading.append(f"| {result.id} | {result.status} | {result.casesObserved} | {result.failed} | "
                       f"{result.skipped} | {result.reason} |")
    (run_dir / "summary.md").write_text("\n".join(heading) + "\n", encoding="utf-8")
    for result in results:
        print(f"{result.id:<9} {result.status:<13} {result.reason}")
    print(f"Report {run_dir / 'report.json'}")


def run_checks(args: argparse.Namespace, root: Path, result_dir: Path, results: list[GateResult],
               npm: list[str], environment: dict[str, str]) -> bool:
    """Execute each suite once. Return whether orchestration itself failed."""
    fault = False
    by_gate = {result.id: result for result in results}
    if args.profile in ("scale", "live"):
        # Future profiles require their specific external proof and cannot borrow local evidence.
        for result in results:
            result.reason = "Profile-specific evidence binding is pending"
        return run_realtime(args, root, result_dir, results, npm, environment)
    if args.profile == "release":
        # Release retains a distinct evidence requirement. Local and live diagnostics
        # cannot automatically certify manual/provider/two-upstream release checks.
        for result in results:
            result.reason = "Release evidence aggregator has not been configured"
        return False
    baseline = by_gate.get("BASE-1")
    if baseline:
        baseline.suite = "static,unit,runner"
        baseline.casesExpected = 4  # static command, runner suite, both required files
        baseline.evidencePaths = []
        outcomes = []
        for label, command in (
            ("static", npm + ["run", "check"]),
            ("runner", [sys.executable, "-m", "unittest", "discover", "-s", "tests/runner", "-v"]),
        ):
            code, output, duration = execute(command, args.timeout, environment, root)
            log = result_dir / f"{label}.log"
            log.write_text(output, encoding="utf-8")
            baseline.evidencePaths.append(log.name)
            baseline.durationMs += duration
            if code == 124:
                fault = True
            if code != 0:
                outcomes.append("fail")
                baseline.failed += 1
            elif label == "runner" and not re.search(r"Ran [1-9]\d* tests? in ", output):
                outcomes.append("inconclusive")
            else:
                outcomes.append("pass")
                baseline.casesObserved += 1
            if args.fail_fast and outcomes[-1] != "pass":
                baseline.status = outcomes[-1]
                baseline.reason = "Foundation command did not complete successfully"
                return fault
        if "fail" in outcomes:
            baseline.status = "fail"
            baseline.reason = "Foundation command failed"
        elif "inconclusive" in outcomes:
            baseline.status = "inconclusive"
            baseline.reason = "Foundation command discovered no tests"

    bindings: dict[str, dict[str, list[Path]]] = {}
    for gate in by_gate:
        if gate == "BASE-1":
            if all((root / name).is_file() for name in BASE_FILES):
                bindings.setdefault("unit", {})[gate] = [root / name for name in BASE_FILES]
            else:
                if baseline and baseline.status != "fail":
                    baseline.status = "inconclusive"
                    baseline.reason = "Required foundation test file missing"
            continue
        for suite, files in available_bindings(root, gate).items():
            bindings.setdefault(suite, {})[gate] = files
    completed: set[str] = set()
    for suite, mapping in bindings.items():
        paths = sorted({path.relative_to(root).as_posix() for files in mapping.values() for path in files})
        raw = result_dir / f"{suite}.raw.json"
        node = shutil.which("node")
        vitest = root / "node_modules" / "vitest" / "vitest.mjs"
        if not node or not vitest.is_file():
            for gate in mapping:
                by_gate[gate].status = "blocked"
                by_gate[gate].reason = "Vitest must be installed before running the test suite"
            continue
        command = [node, str(vitest), "run", "--no-file-parallelism", *paths,
                   "--reporter=json", f"--outputFile={raw}"]
        code, output, duration = execute(command, args.timeout, environment, root)
        log = result_dir / f"{suite}.log"
        log.write_text(output, encoding="utf-8")
        entries: list[dict] = []
        malformed = False
        try:
            entries = collect_vitest(raw)
        except (OSError, ValueError, KeyError, TypeError):
            malformed = True
        finally:
            raw.unlink(missing_ok=True)
        if code == 124 or (malformed and code != 0):
            fault = True
        for gate, files in mapping.items():
            result = by_gate[gate]
            completed.add(gate)
            result.suite = ",".join(dict.fromkeys(filter(None, (result.suite, suite))))
            matching = [
                entry for entry in entries
                if (gate == "BASE-1" and any(Path(entry["file"]).resolve() == file.resolve() for file in files))
                or (gate != "BASE-1" and re.search(marker(gate), entry["name"]))
            ]
            if gate == "BASE-1":
                covered = {Path(entry["file"]).resolve() for entry in matching if entry["status"] == "passed"}
                status, observed, failed, skipped, reason = evaluate_assertions(matching, len(files))
                if len(covered) != len(files) and status == "pass":
                    status, reason = "inconclusive", "A required foundation test file did not pass"
            else:
                status, observed, failed, skipped, reason = evaluate_assertions(matching)
                result.casesExpected += 1
            if malformed:
                status, reason = "inconclusive", "Missing or malformed test report"
            elif code != 0 and status == "pass":
                status, reason = "fail", "Suite process failed"
            if result.status != "fail" and (result.status != "inconclusive" or status == "fail"):
                result.status, result.reason = status, reason
            result.casesObserved += observed
            result.failed += failed
            result.skipped += skipped
            result.durationMs += duration
            result.evidencePaths = [*(result.evidencePaths or []), log.name]
        if args.fail_fast and any(by_gate[gate].status != "pass" for gate in mapping):
            break
    for result in results:
        if result.status == "not_run" and not result.reason:
            result.reason = "No demonstrated test binding for this gate"
    if not args.fail_fast or all(result.status == "pass" or result.id in ("LOAD-1", "LOAD-2") for result in results):
        fault = run_realtime(args, root, result_dir, results, npm, environment) or fault
    return fault


def main(argv: list[str] | None = None, root: Path = ROOT) -> int:
    cli = parser()
    args = cli.parse_args(argv)
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        cli.error("Timeout must be a positive finite number")
    if args.list:
        for gate in GATES:
            suites = ",".join(available_bindings(root, gate)) or ("static,unit,runner" if gate == "BASE-1" else "planned")
            print(f"{first_step(gate)}  {gate:<9} {suites}")
        return 0
    try:
        public = args.profile in ("live", "release")
        value = args.base_url or os.environ.get("BASE_URL")
        if public and not value:
            raise ValueError("Public verification requires an explicit candidate origin")
        target = validate_origin(value, public) if value else None
        selected = select_gates(args, root)
    except ValueError as error:
        cli.error(str(error))
    npm = npm_prefix()
    if not npm or not (root / "package.json").is_file():
        print("Required npm workspace or npm executable unavailable", file=sys.stderr)
        return 2
    environment = dict(os.environ)
    if target:
        environment["BASE_URL"] = target
    revision = git_revision(root) if shutil.which("git") else "uncommitted"
    started = now()
    result_dir = args.out.resolve() / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:8])
    result_dir.mkdir(parents=True)
    results = [GateResult(gate, args.step or first_step(gate), "", args.profile) for gate in selected]
    try:
        fault = run_checks(args, root, result_dir, results, npm, environment)
        exit_code = calculate_exit(results, fault)
    except KeyboardInterrupt:
        exit_code = 130
    except (OSError, ValueError, KeyError, TypeError):
        print("Verification runner fault", file=sys.stderr)
        exit_code = 4
    report_results(result_dir, args, started, revision, results, exit_code, target)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
