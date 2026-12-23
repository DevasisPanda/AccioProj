# Assignment and review record

[Agent rules](../AGENTS.md) · [Board](tasks.md) · [Gate registry](../tests/README.md)

Copy this form into a future task record or review message. The coordinator may keep records under `docs/evidence/<step>/<task>.md` after execution begins. Store generated logs and traces outside the source tree or in ignored artifacts. This template is deliberately empty.

## Assignment

| Field | Fill before work |
| --- | --- |
| Step, task ID, title | … |
| Owner and reviewer | … |
| Revision or base | … |
| Prerequisites and links to accepted evidence | … |
| Scope, exact paths and reserved shared files | … |
| Required public behaviour and chosen assumptions | … |
| Fixture and expected failing case | … |
| Required gates, test environment and stop conditions | … |

## Result

- **Behaviour delivered** — Describe one successful scenario and a prevented failure.
- **Files changed** — List each path and why it changed. Call out schema, wire or configuration changes.
- **Decisions** — Cite the applicable decision ID or record a coordinated change and affected consumers.
- **Risks and limitations** — State what was skipped, unmeasured, environment-dependent or observed to fail.
- **Rollback** — Explain how to return to a compatible version while preserving committed match history.
- **Next owner** — Name the unblocked task IDs, their exact inputs and any remaining dependency.

| Gate ID | Command or manual action | Expected | Observed | Environment and revision | Evidence link | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| … | … | … | … | … | … | … |

## Reviewer checklist

- [ ] The assigned paths and diff agree. No unrelated edits, leaked keys or fabricated results.
- [ ] The required status, body, cursor semantics and role restrictions are independently exercised where applicable.
- [ ] At least one regression would fail against the previous behaviour. The author checked the relevant race or outage path.
- [ ] The fixture and observed result agree without deriving the expected value from the code under test.
- [ ] Evidence identifies the environment and revision. Failure details and skipped checks are visible.
- [ ] Any shared contract changed together with all producers, consumers, tests and documentation.
- [ ] The coordinator has integrated the task and rerun the step gate before unlocking the next step.

## Blocker format

Record the smallest reproducing input, expected outcome, observed error, first failing dependency, safe recovery attempts, impact and tasks still safe to work on. A missing real provider, device or public link is an evidence gap. Keep local test results available and identify which live claim remains outstanding.
