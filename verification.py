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
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener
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
    "e2e": "test:e2e",
}
LIVE_GATES = ("HTTP-3", "LOAD-1", "LOAD-2")
SCALE_GATES = ("SCALE-1", "LOAD-1", "LOAD-2", "CHAT-1")
BASE_FILES = ("tests/unit/contracts.test.ts", "tests/unit/config.test.ts")
SECRET_ENV = re.compile(r"SECRET|PASSWORD|TOKEN|API_KEY|DATABASE_URL|REDIS_URL|PRIVATE_KEY", re.I)
PUBLIC_SMOKE_PATHS = ("H01", "H04", "H05", "H07")
MANUAL_RELEASE_GATES = {"UI-1", "BONUS-1", "BONUS-2", "BONUS-3", "RUN-1", "REL-1"}
MANUAL_ONLY_GATES = {"RUN-1"}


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


def unbound_test_files(root: Path) -> list[Path]:
    """Return runnable test files not bound to any gate marker (excluding BASE_FILES)."""
    base_resolved = {(root / name).resolve() for name in BASE_FILES}
    bound: set[Path] = set()
    for gate in GATES:
        for files in available_bindings(root, gate).values():
            for path in files:
                bound.add(path.resolve())
    missing: list[Path] = []
    for suite in SUITES:
        for path in test_files(root, suite):
            resolved = path.resolve()
            if resolved not in base_resolved and resolved not in bound:
                missing.append(path)
    return sorted(missing)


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
        realtime = (root / "tests" / "realtime" / "load.ts").is_file() and (root / "apps/server/src/main.ts").is_file()
        selected = [gate for gate in GATES if gate == "BASE-1" or available_bindings(root, gate)
                    or realtime and gate in ("LOAD-1", "LOAD-2")]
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


def configured_provider(environment: dict[str, str], root: Path) -> bool:
    settings = {}
    dotenv = root / ".env"
    if dotenv.is_file():
        for line in dotenv.read_text(encoding="utf-8", errors="replace").splitlines():
            key, separator, value = line.partition("=")
            if separator and key.strip() in ("LLM_MODE", "LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL"):
                settings[key.strip()] = value.strip().strip("\"'")
    settings.update({key: value for key, value in environment.items() if key.startswith("LLM_")})
    required = ("LLM_PROVIDER", "LLM_API_KEY", "LLM_MODEL")
    return settings.get("LLM_MODE") == "real" and all(
        settings.get(key, "").strip()
        and not re.search(r"^(replace[-_ ]with|change[-_ ]me|your[-_ ]|example|placeholder)", settings[key], re.I)
        for key in required
    )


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


def collect_playwright(path: Path) -> list[dict]:
    report = json.loads(path.read_text(encoding="utf-8"))
    assertions = []

    def walk(suite: dict, parents: list[str]) -> None:
        names = [*parents, suite.get("title", "")]
        for spec in suite.get("specs", []):
            name = " ".join([*names, spec["title"]])
            for test in spec["tests"]:
                attempts = test["results"]
                status = "pending" if not attempts else attempts[-1]["status"]
                if status not in ("passed", "skipped", "pending"):
                    status = "failed"
                if test.get("status") == "flaky":
                    status = "failed"
                assertions.append({"file": spec.get("file", ""), "name": name, "status": status})
        for child in suite.get("suites", []):
            walk(child, names)

    for suite in report["suites"]:
        walk(suite, [])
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
    if len(records) != 10 or {row["clientId"] for row in records} != set(range(41, 51)):
        return False
    for row in records:
        last, head = row["lastApplied"], row["syncHead"]
        if type(last) is not int or type(head) is not int or not 0 <= last < head:
            return False
        expected = row["expectedSeqs"]
        if len(expected) != head - last or row["observedSeqs"] != expected:
            return False
        if any(seq != last + index for index, seq in enumerate(expected, 1)):
            return False
        if any(row.get(field) != 0 for field in ("gaps", "duplicates", "outOfOrder")):
            return False
        disconnected, resumed = row.get("disconnectedAt"), row.get("resumedAt")
        if type(disconnected) is not int or type(resumed) is not int or resumed - disconnected < 15_000:
            return False
    return True


def expected_live_matrix(report: dict, durable_history: list[dict], reconnects: list[dict]) -> set[tuple[str, int]]:
    """Recreate the sample matrix from stored deliveries and the ten reconnect cursors."""
    start, first, final, end = (report[key] for key in ("start", "firstEnd", "finalStart", "end"))
    if not all(type(value) is int for value in (start, first, final, end)):
        raise ValueError("Invalid load window")
    if start < 0 or first - start < 30 or final < first or end - final < 10 or end - start != len(durable_history):
        raise ValueError("Insufficient live measurement windows")
    for seq, ball in enumerate(durable_history, start + 1):
        timestamp = ball["serverTimestamp"]
        if ball["seq"] != seq or ball["matchId"] != "demo" or type(timestamp) is not int or timestamp <= 0:
            raise ValueError("Invalid durable history")
    if not assess_reconnects(reconnects):
        raise ValueError("Invalid reconnect records")
    by_client = {row["clientId"]: row for row in reconnects}
    for rec in reconnects:
        if not first <= rec["lastApplied"] < rec["syncHead"] <= final:
            raise ValueError("Reconnect replay overlaps a common live measurement window")
    return {
        (str(client), ball["seq"])
        for client in range(1, 51)
        for ball in durable_history
        if client not in by_client or not by_client[client]["lastApplied"] < ball["seq"] <= by_client[client]["syncHead"]
    }


def assess_scale_identity(report: dict) -> tuple[bool, str]:
    """Verify two-node scale traffic using distinct WebSocket X-Krikbuzz-Instance identities.

    Two distinct origins without WebSocket backend identity headers do not prove
    multi-instance participation and are rejected explicitly as origin-only evidence.
    """
    upstreams = report.get("upstreams", [])
    two_upstreams = (
        isinstance(upstreams, list)
        and len(upstreams) == 2
        and type(report.get("changedUpstreams")) is int
        and report.get("changedUpstreams") == 10
        and all(isinstance(item, dict) and type(item.get("initialClients")) is int for item in upstreams)
        and sorted(item["initialClients"] for item in upstreams) == [25, 25]
    )
    instances = report.get("backendInstances")
    if not isinstance(instances, list):
        return False, "Missing WebSocket X-Krikbuzz-Instance backend identity evidence"
    if len(instances) == 0:
        if report.get("instanceHeaderExposed") is False and two_upstreams:
            return False, "Origin-only evidence: X-Krikbuzz-Instance header absent on WebSocket upgrades"
        if report.get("instanceHeaderExposed") is True:
            return False, "WebSocket upgrades lacked X-Krikbuzz-Instance identity header"
        return False, "Load test lacks verified two-instance WebSocket identity evidence"
    if report.get("allClientsHaveInstance") is False:
        return False, "One or more WebSocket handshakes lacked X-Krikbuzz-Instance identity"
    clients = report.get("clients")
    if isinstance(clients, list) and any(
        not isinstance(client.get("backendInstances"), list)
        or not client["backendInstances"]
        or not client["backendInstances"][0]
        or not client["backendInstances"][-1]
        for client in clients
        if isinstance(client, dict)
    ):
        return False, "One or more WebSocket handshakes lacked X-Krikbuzz-Instance identity"
    changed_instances = report.get("changedBackendInstances")
    if len(instances) == 1:
        return False, "Both origins resolved to a single backend instance; expected 2 distinct X-Krikbuzz-Instance identities"
    if (
        len(instances) != 2
        or type(changed_instances) is not int
        or changed_instances != 10
        or not all(isinstance(item, dict) and type(item.get("initialClients")) is int for item in instances)
        or sorted(item["initialClients"] for item in instances) != [25, 25]
    ):
        return False, "Load test lacks two distinct backend instances (25/25 initial) and 10 cross-instance reconnects"
    if not two_upstreams:
        return False, "Load test lacks two distinct origins (25/25 initial) and 10 cross-origin reconnects"
    return True, ""


def assess_cadence(report: dict, deliveries: list[dict]) -> bool:
    start, end = report["start"], report["end"]
    if type(start) is not int or type(end) is not int or not 0 <= start < end or end - start != len(deliveries):
        return False
    timestamps = []
    for sequence, delivery in enumerate(deliveries, start + 1):
        timestamp = delivery["serverTimestamp"]
        if delivery["matchId"] != "demo" or delivery["seq"] != sequence or type(timestamp) is not int or timestamp <= 0:
            return False
        timestamps.append(timestamp)
    return timestamps[-1] - timestamps[0] >= 60_000 and all(
        0 <= second - first <= 3000 for first, second in zip(timestamps, timestamps[1:])
    )


def git_revision(root: Path) -> str:
    result = subprocess.run(["git", "rev-parse", "HEAD"], cwd=root, capture_output=True, text=True, check=False)
    if result.returncode:
        return "uncommitted"
    dirty = subprocess.run(["git", "status", "--porcelain"], cwd=root, capture_output=True, text=True, check=False)
    return result.stdout.strip() + ("+dirty" if dirty.stdout.strip() else "")


def calculate_exit(results: list[GateResult], runner_fault: bool = False,
                   unattributed_failure: bool = False) -> int:
    if runner_fault:
        return 4
    if unattributed_failure or any(result.status == "fail" for result in results):
        return 1
    if any(result.status != "pass" for result in results):
        return 3
    return 0


def prior_evidence(directory: Path | None, revision: str, target: str | None) -> dict[tuple[str, str], Path]:
    """Collect only complete, same-revision evidence records with existing artifacts."""
    result: dict[tuple[str, str], Path] = {}
    if directory is None or not directory.is_dir() or revision == "uncommitted" or revision.endswith("+dirty"):
        return result
    for path in directory.rglob("report.json"):
        try:
            report = json.loads(path.read_text(encoding="utf-8"))
            if report["schemaVersion"] != 1 or report["revision"] != revision:
                continue
            profile = report["profile"]
            if profile not in ("local", "scale", "live") or (profile == "live" and report["target"] != target):
                continue
            started = datetime.fromisoformat(report["startedAt"])
            finished = datetime.fromisoformat(report["finishedAt"])
            if started > finished or finished > datetime.now(timezone.utc):
                continue
            for gate in report["gates"]:
                if (
                    gate["id"] not in GATES
                    or gate["status"] != "pass"
                    or gate["failed"] or gate["skipped"]
                    or gate["casesObserved"] < max(1, gate["casesExpected"])
                    or not gate["evidencePaths"]
                    or not all((path.parent / name).is_file() for name in gate["evidencePaths"])
                ):
                    continue
                result[(profile, gate["id"])] = path
        except (OSError, KeyError, TypeError, ValueError):
            continue
    for path in directory.rglob("manual*.json"):
        try:
            record = json.loads(path.read_text(encoding="utf-8"))
            gate = record["gate"]
            if (record["schemaVersion"] == 1 and record["revision"] == revision and record["target"] == target
                and gate in MANUAL_RELEASE_GATES
                and record["status"] == "pass"
                and all(isinstance(record[key], str) and record[key].strip()
                        for key in ("operator", "device", "feature", "observed"))
                and datetime.fromisoformat(record["observedAt"]) <= datetime.now(timezone.utc)
                and record["evidencePaths"]
                and all((path.parent / name).is_file() for name in record["evidencePaths"])):
                result[("manual", gate)] = path
        except (OSError, KeyError, TypeError, ValueError):
            continue
    return result


def evaluate_release(args: argparse.Namespace, revision: str, target: str | None, results: list[GateResult]) -> None:
    """Reconcile independently run local, scale, live, and manual evidence."""
    evidence = prior_evidence(args.evidence, revision, target)
    for result in results:
        if result.id == "REL-1":
            continue
        requirements = [] if result.id in MANUAL_ONLY_GATES else ["local"]
        if result.id in ("LOAD-1", "LOAD-2"):
            requirements.extend(("scale", "live"))
        if result.id == "SCALE-1":
            requirements.append("scale")
        if result.id == "HTTP-3":
            requirements.append("live")
        if result.id in MANUAL_RELEASE_GATES:
            requirements.append("manual")
        result.casesExpected = len(requirements)
        matching = [evidence[(profile, result.id)] for profile in requirements if (profile, result.id) in evidence]
        missing = [profile for profile in requirements if (profile, result.id) not in evidence]
        result.casesObserved = len(matching)
        result.environment = ",".join(requirements)
        result.evidencePaths = [str(path) for path in matching]
        result.suite = "evidence"
        result.status = "inconclusive" if missing else "pass"
        result.reason = "Missing same-revision evidence: " + ", ".join(missing) if missing else ""
    release = next(result for result in results if result.id == "REL-1")
    release.suite = "evidence"
    review = evidence.get(("manual", "REL-1"))
    release.casesExpected = len(results)
    release.casesObserved = sum(result.status == "pass" for result in results) + int(review is not None)
    release.evidencePaths = [str(review)] if review else []
    release.status = "pass" if release.casesObserved == release.casesExpected else "inconclusive"
    release.reason = "" if release.status == "pass" else (
        "Missing release review record" if release.casesObserved == release.casesExpected - 1 and not review
        else "One or more release requirements lack evidence"
    )


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def public_get(origin: str, suffix: str, timeout: float):
    request = Request(origin + suffix, headers={"Accept": "application/json"}, method="GET")
    with build_opener(NoRedirects).open(request, timeout=timeout) as response:
        if response.status != 200:
            raise ValueError("Unexpected HTTP response status")
        return json.loads(response.read(1_000_001))


def run_public_smoke(args: argparse.Namespace, result_dir: Path, result: GateResult, target: str) -> None:
    """Probe read-only routes on the authorized candidate. The local suite proves write contracts."""
    result.suite = "public read-only smoke"
    result.casesExpected = len(PUBLIC_SMOKE_PATHS)
    before = time.monotonic()
    timeout = min(args.timeout, 10)
    observed: list[str] = []
    cursor = 0
    failure = False
    try:
        if public_get(target, "/api/health", timeout) != {"status": "ok"}:
            raise ValueError("Unexpected health response")
        observed.append("H01")
        matches = public_get(target, "/api/matches", timeout)
        demo = next((row for row in matches if isinstance(row, dict) and row.get("id") == "demo"), {})
        cursor = demo.get("latestSeq")
        if demo.get("status") != "live" or type(cursor) is not int or cursor < 1:
            raise ValueError("Missing live demo cursor")
        observed.append("H04")
        history = public_get(target, f"/api/matches/demo/balls?since={cursor - 1}", timeout)["balls"]
        if not history or any(row.get("matchId") != "demo" or row.get("seq") != cursor + offset
                              or type(row.get("serverTimestamp")) is not int
                              for offset, row in enumerate(history)):
            raise ValueError("Missing or out-of-order committed delivery")
        observed.append("H05")
        board = public_get(target, "/api/matches/demo/leaderboard", timeout)
        if not isinstance(board, list):
            raise ValueError("Unexpected leaderboard response")
        observed.append("H07")
    except (URLError, OSError, ValueError, TypeError, AttributeError, KeyError):
        failure = True
    result.status = "fail" if failure else "pass"
    result.casesObserved = len(observed) + int(failure)
    result.failed = int(failure)
    result.reason = f"{PUBLIC_SMOKE_PATHS[len(observed)]} read-only smoke failed" if failure else ""
    result.durationMs = round((time.monotonic() - before) * 1000)
    path = result_dir / "public-smoke.json"
    path.write_text(json.dumps({"passed": observed, "failed": result.reason or None}, indent=2) + "\n",
                    encoding="utf-8")
    result.evidencePaths = [path.name]


def run_realtime(args: argparse.Namespace, root: Path, result_dir: Path,
                 results: list[GateResult], npm: list[str], environment: dict[str, str]) -> bool:
    """Use the independent load client and recompute its attendance and reconnect verdicts."""
    selected = [result for result in results if result.id in ("LOAD-1", "LOAD-2")]
    simulator = next((result for result in results if result.id == "SIM-1" and result.status == "pass"), None)
    if not selected and simulator is None:
        return False
    for result in selected:
        result.suite = "realtime"
        result.casesExpected = 1
    if not (root / "tests" / "realtime" / "load.ts").is_file():
        for result in selected:
            result.reason = "Realtime harness has not been implemented"
        if simulator:
            simulator.status = "inconclusive"
            simulator.reason = "Simulator cadence harness has not been implemented"
        return False
    if args.profile == "scale" and (not environment.get("BASE_URL") or not environment.get("SCALE_PEER_URL")):
        for result in selected:
            result.status, result.reason = "blocked", "Scale profile requires an explicit verified two-node origin"
        return False
    artifact_dir = result_dir / "realtime"
    artifact_dir.mkdir()
    child_environment = {**environment, "VERIFY_REALTIME_OUT": str(artifact_dir),
                         "VERIFICATION_RUN_ID": result_dir.name, "VERIFY_CADENCE_ONLY": "0" if selected else "1"}
    if args.profile == "local" and not environment.get("BASE_URL"):
        child_environment["VERIFY_START_LOCAL"] = "1"
    else:
        child_environment["VERIFY_START_LOCAL"] = "0"
    code, output, duration = execute(npm + ["run", "test:realtime"], args.timeout, child_environment, root)
    log_path = result_dir / "realtime.log"
    log_path.write_text(output, encoding="utf-8")
    try:
        report = json.loads((artifact_dir / "report.json").read_text(encoding="utf-8"))
        durable_history = json.loads((artifact_dir / "history.json").read_text(encoding="utf-8"))
        if report["runId"] != result_dir.name:
            raise ValueError("Stale load report")
    except (OSError, KeyError, ValueError, TypeError):
        report, durable_history = None, None
    if simulator:
        simulator.casesExpected += 1
        simulator.durationMs += duration
        simulator.suite += ",cadence"
        simulator.evidencePaths = [*(simulator.evidencePaths or []), log_path.name]
        if report is None or durable_history is None:
            simulator.status, simulator.reason = "inconclusive", "Missing stored deliveries for the cadence check"
        else:
            try:
                cadence_passed = assess_cadence(report, durable_history)
            except (TypeError, ValueError, KeyError):
                cadence_passed = False
            simulator.casesObserved += 1
            simulator.evidencePaths.extend(("realtime/report.json", "realtime/history.json"))
            if not cadence_passed:
                simulator.status, simulator.reason = "fail", "Expected 60 seconds with every stored delivery gap at most three seconds"
                simulator.failed += 1
    if not selected:
        return code == 124
    try:
        if report is None or durable_history is None:
            raise ValueError("Missing stored history")
        reconnects = json.loads((artifact_dir / "reconnects.json").read_text(encoding="utf-8"))
        expected = expected_live_matrix(report, durable_history, reconnects)
        declared = [(str(client), seq) for client, seq in
                    json.loads((artifact_dir / "expected-pairs.json").read_text(encoding="utf-8"))]
        if len(expected) != len(declared) or expected != set(declared):
            raise ValueError("Reported matrix differs from the independent reconstruction")
        timestamps = {ball["seq"]: ball["serverTimestamp"] for ball in durable_history}
        with (artifact_dir / "samples.csv").open(encoding="utf-8", newline="") as source:
            samples = []
            for row in csv.DictReader(source):
                seq, timestamp = int(row["seq"]), int(row["serverTimestamp"])
                if (row["runId"] != result_dir.name or row["matchId"] != "demo" or row["phase"] != "live"
                    or timestamps.get(seq) != timestamp):
                    raise ValueError("Live sample metadata differs from the stored delivery")
                samples.append({"clientId": row["clientId"], "seq": seq,
                                "receivedAtMs": int(row["receivedAtMs"]), "serverTimestamp": timestamp})
        load = assess_load(expected, samples)
        timestamps_in_order = [ball["serverTimestamp"] for ball in durable_history]
        cadence = [
            second - first for first, second in zip(timestamps_in_order, timestamps_in_order[1:])
        ]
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
        if result.id == "LOAD-1" and any(interval < 0 or interval > 3000 for interval in cadence):
            status = "fail"
        if result.id == "LOAD-1" and status == "pass":
            clock = report["latencySummary"].get("clockUncertaintyMs")
            if (type(clock) not in (int, float) or not math.isfinite(clock) or clock < 0
                or load["maxMs"] + clock >= 1000):
                status = "inconclusive"
        if status not in ("pass", "fail", "inconclusive"):
            status = "inconclusive"
        result.status = status
        result.casesObserved = 1
        result.failed = int(status == "fail")
        result.durationMs = duration
        result.evidencePaths = ["realtime.log", "realtime/report.json", "realtime/samples.csv",
                                "realtime/reconnects.json", "realtime/expected-pairs.json", "realtime/history.json"]
        if args.profile == "scale":
            scale_ok, scale_reason = assess_scale_identity(report)
            if not scale_ok:
                result.status = "fail" if status == "fail" else "inconclusive"
                result.failed = int(result.status == "fail")
                result.reason = report.get("scaleReason") or scale_reason
            else:
                result.reason = "" if status == "pass" else "Attendance, reconnect or timing evidence did not meet the gate"
        else:
            result.reason = "" if status == "pass" else "Attendance, reconnect or timing evidence did not meet the gate"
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
               npm: list[str], environment: dict[str, str]) -> tuple[bool, bool]:
    """Execute each suite once. Return (runner_fault, unattributed_suite_failure)."""
    fault = False
    unattributed_failure = False
    by_gate = {result.id: result for result in results}
    if args.profile == "live":
        if smoke := by_gate.get("HTTP-3"):
            run_public_smoke(args, result_dir, smoke, environment["BASE_URL"])
            if args.fail_fast and smoke.status != "pass":
                return False
        return run_realtime(args, root, result_dir, results, npm, environment)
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
                return fault, unattributed_failure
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
    priority = {"not_run": 0, "pass": 1, "inconclusive": 2, "blocked": 3, "fail": 4}

    def record_status(result: GateResult, status: str, reason: str) -> None:
        if priority[status] >= priority[result.status]:
            result.status, result.reason = status, reason

    for suite, mapping in bindings.items():
        if suite == "providers" and not configured_provider(environment, root):
            for gate in mapping:
                record_status(by_gate[gate], "blocked", "Real LLM mode, provider, key and model configuration is required")
            if args.fail_fast:
                break
            continue
        paths = sorted({path.relative_to(root).as_posix() for files in mapping.values() for path in files})
        raw = result_dir / f"{suite}.raw.json"
        node = shutil.which("node")
        cli = root / "node_modules" / ("playwright/cli.js" if suite == "e2e" else "vitest/vitest.mjs")
        if not node or not cli.is_file():
            for gate in mapping:
                record_status(by_gate[gate], "blocked", "The test runner must be installed before running the suite")
            if args.fail_fast:
                break
            continue
        child_environment = environment
        filters = "|".join(marker(gate) for gate in mapping) if "BASE-1" not in mapping else ""
        if suite == "e2e":
            # Keep request bodies and bearer headers out of verifier artifacts.
            command = [node, str(cli), "test", *paths, "--reporter=json", "--trace=off"]
            if filters:
                command.extend(("--grep", filters))
            child_environment = {**environment, "PLAYWRIGHT_JSON_OUTPUT_FILE": str(raw)}
        else:
            command = [node, str(cli), "run", "--no-file-parallelism", *paths,
                       "--reporter=json", f"--outputFile={raw}"]
            if filters:
                command.extend(("--testNamePattern", filters))
        code, output, duration = execute(command, args.timeout, child_environment, root)
        log = result_dir / f"{suite}.log"
        log.write_text(output, encoding="utf-8")
        entries: list[dict] = []
        malformed = False
        try:
            entries = collect_playwright(raw) if suite == "e2e" else collect_vitest(raw)
        except (OSError, ValueError, KeyError, TypeError):
            malformed = True
        finally:
            raw.unlink(missing_ok=True)
        if code == 124 or (malformed and code != 0):
            fault = True
        suite_had_attributed_failure = False
        per_gate_eval = []
        for gate, files in mapping.items():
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
            if failed:
                suite_had_attributed_failure = True
            per_gate_eval.append((gate, status, observed, failed, skipped, reason))
        if code != 0 and not malformed and not suite_had_attributed_failure:
            unattributed_failure = True
        for gate, status, observed, failed, skipped, reason in per_gate_eval:
            result = by_gate[gate]
            result.suite = ",".join(dict.fromkeys(filter(None, (result.suite, suite))))
            if gate != "BASE-1":
                result.casesExpected += 1
            if malformed:
                status, reason = "inconclusive", "Missing or malformed test report"
            elif code != 0 and failed == 0:
                status = "inconclusive"
                reason = (
                    f"Shared {suite} process exited nonzero (another gate failed); this gate had 0 failed assertions"
                    if suite_had_attributed_failure
                    else f"Shared {suite} process exited nonzero due to a hook, teardown, or unattributed failure"
                )
            record_status(result, status, reason)
            result.casesObserved += observed
            result.failed += failed
            result.skipped += skipped
            result.durationMs += duration
            result.evidencePaths = [*(result.evidencePaths or []), log.name]
        if args.fail_fast and (code != 0 or any(by_gate[gate].status != "pass" for gate in mapping)):
            break
    for result in results:
        if result.status == "not_run" and not result.reason:
            result.reason = "No demonstrated test binding for this gate"
    if not args.fail_fast or all(result.status == "pass" or result.id in ("LOAD-1", "LOAD-2") for result in results):
        fault = run_realtime(args, root, result_dir, results, npm, environment) or fault
    return fault, unattributed_failure


def main(argv: list[str] | None = None, root: Path = ROOT) -> int:
    cli = parser()
    args = cli.parse_args(argv)
    if not math.isfinite(args.timeout) or args.timeout <= 0:
        cli.error("Timeout must be a positive finite number")
    if args.list:
        has_realtime = (root / "tests" / "realtime" / "load.ts").is_file()
        for gate in GATES:
            bound = list(available_bindings(root, gate))
            if has_realtime and gate in ("LOAD-1", "LOAD-2") and "realtime" not in bound:
                bound.append("realtime")
            suites = ",".join(bound) or ("static,unit,runner" if gate == "BASE-1" else "planned")
            print(f"{first_step(gate)}  {gate:<9} {suites}")
        return 0
    try:
        public = args.profile in ("live", "release")
        value = args.base_url or os.environ.get("BASE_URL")
        if public and not value:
            raise ValueError("Public verification requires an explicit candidate origin")
        target = validate_origin(value, public) if value else None
        peer = os.environ.get("SCALE_PEER_URL") if args.profile == "scale" else None
        if peer:
            peer = validate_origin(peer, False)
            if target == peer:
                raise ValueError("Scale verification requires distinct loopback upstreams")
        selected = select_gates(args, root)
    except ValueError as error:
        cli.error(str(error))
    npm = npm_prefix()
    if not npm or not (root / "package.json").is_file():
        print("Required npm workspace or npm executable unavailable", file=sys.stderr)
        return 2
    environment = dict(os.environ)
    environment.pop("SCALE_PEER_URL", None)
    if peer:
        environment["SCALE_PEER_URL"] = peer
    if target:
        environment["BASE_URL"] = target
    revision = git_revision(root) if shutil.which("git") else "uncommitted"
    started = now()
    result_dir = args.out.resolve() / (datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex[:8])
    result_dir.mkdir(parents=True)
    results = [GateResult(gate, args.step or first_step(gate), "", args.profile) for gate in selected]
    try:
        if args.profile == "release":
            evaluate_release(args, revision, target, results)
            fault = False
            unattributed_failure = False
        elif args.profile == "live":
            fault = run_checks(args, root, result_dir, results, npm, environment)
            unattributed_failure = False
        else:
            fault, unattributed_failure = run_checks(args, root, result_dir, results, npm, environment)
        exit_code = calculate_exit(results, fault, unattributed_failure)
    except KeyboardInterrupt:
        exit_code = 130
    except (OSError, ValueError, KeyError, TypeError):
        print("Verification runner fault", file=sys.stderr)
        exit_code = 4
    report_results(result_dir, args, started, revision, results, exit_code, target)
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
