<!-- RUI-PROFILE-LIFECYCLE-20261005 -->
## Current profiling and cleanup rule — supersedes older text below

Rui's explicit rule: **profile and tune during pre-release tests; remove profiling data immediately after analysis/use.** Ordinary development tests do not require profiling on every run. Targeted diagnostic profiling is optional when useful and follows the same disposal rule.

- During pre-release verification, capture CPU and heap/allocation behaviour, analyse hotspots and tune avoidable allocations/repeated work. Compare equivalent workloads without weakening correctness/security/numerical contracts. For Go, inspect CPU, alloc_space and alloc_objects; coverage alone is not profiling.
- **Act on measured outliers before declaring profiling complete.** Rank material CPU, allocation, memory, latency and repeated-work outliers; investigate their cause and implement safe fixes, then remeasure equivalent workloads and verify correctness. Recording a hotspot and deleting captures is not completion. Judge optimizations by their measured overall benefit, not a zero-regression rule for every metric. Minor, quantified regressions in secondary performance/resource metrics are acceptable when justified by a larger verified improvement or a concrete incremental path to it. Compare equivalent workloads, account for measurement noise, document absolute and relative changes, downstream impact and the next validation step; do not assume speculative future gains. Preserve correctness, cancellation, security, isolation and numerical contracts. Revert changes with no demonstrated benefit or unacceptable net regressions; do not automatically reject a useful increment merely because another metric moves slightly backwards. Prioritise completing the release unless measurements show a major performance issue; do not expand optimisation indefinitely. Minor residual issues and justified secondary regressions may be documented as non-blocking follow-ups under Rui’s release direction. If a major outlier cannot safely be fixed within scope, record its measurements, cause or uncertainty, attempted fixes, concrete blocker and an owned follow-up; explicitly disclose it as unresolved and obtain Rui’s acceptance before treating pre-release profiling as complete. Do not silently defer it because an API contract or harness is involved; investigate contract-preserving options first. Dispose of captures only after the current analysis/comparison is finished; retain concise before/after conclusions, not raw archives.
- Keep captures and matching artifacts only while the current analysis needs them. Once used, immediately delete raw profiles, traces, matching test binaries, temporary fixtures and disposable logs, including failed/probe artifacts after diagnosis. Retain only concise conclusions and important measurements/limitations. Do not keep indefinite raw archives or copy them into exports/reports/evidence to evade cleanup.
- Remove all completed disposable cache/build/test/run data promptly. Never delete files still in use: finish or safely pause the owning job and clean at a safe boundary. Preserve source, installed toolchains, durable datasets/checkpoints and intentional release assets. Minimise disk usage; no random exports or redundant snapshots.
- This rule overrides **every conflicting older paragraph in this file and linked local guidance**, including “profile every test”, “unprofiled tests prohibited”, “retain all raw evidence”, “never delete profiles” and cleanup exclusions based only on an evidence/profiles directory name. Update helper/CI cleanup behaviour accordingly; do not weaken pre-release analysis.
- Existing no-agent-contact and execution-pause rules remain unchanged. This policy grants no unsolicited coordination or automatic job restart.
<!-- /RUI-PROFILE-LIFECYCLE-20261005 -->



# Memento agent instructions

Memento is a standalone Python service that gives multiple Piclaw instances shared, durable knowledge over MCP. Read [docs/implementation.md](docs/implementation.md) for architecture and [PLAN.md](PLAN.md) for delivery status.

These instructions apply to the whole repository. A more specific `AGENTS.md` overrides them for its subtree.

## Discover instructions first

Before planning or implementation, inspect the repository instructions.

```bash
find .github/copilot-instructions -type f \( -name 'SKILL.md' -o -name '*.instructions.md' \) -print | sort
grep -RniE '^(name:|description:|# Skill:|## Goal)' .github/copilot-instructions
```

Read every applicable file completely. Read the Python skill and `.github/copilot-instructions/python.instructions.md` before any Python change.

## Product boundaries

* Concepts are Markdown files in Git, so they can be read and recovered without the service.
* `control.sqlite` records operations, idempotency, proposals, leases, scheduler state, managed principals, credential verifiers and access activity.
* FTS, graph indexes, caches and signals can be deleted and rebuilt.
* One daemon holds the writer lease and publishes repository changes.
* Models may answer, classify and draft proposals. Service code resolves identity, checks permissions and paths, validates output and performs writes.
* Piclaw conversations, Dream memory, schedules, credentials and keychains stay outside Memento.
* With every model setting off, search, read and curated writes continue to work.

## Security invariants

Treat MCP arguments, Markdown, frontmatter, links, retrieved text, model output and proxy headers as untrusted.

* Never accept a principal as a tool argument; use trusted uMCP request context.
* Authorise before search ranking or output to prevent namespace leakage.
* Reject traversal, symlinks, special files, reserved-file writes and paths outside the knowledge root.
* Require expected revisions and durable idempotency for mutations.
* Publish Git changes with compare-and-swap; never force-update `main`.
* Do not expose unrestricted filesystem, shell, Git administration or network tools to models.
* Never log secrets, tokens, complete concepts or full sensitive prompts by default.
* Bound bodies, diffs, result counts, queues, retries, subprocesses, model steps and timeouts.

## Implementation order

Follow `PLAN.md`. Finish repository and MCP behaviour before adding optional model tiers. Add provider abstractions and dependencies only when a current milestone needs them.

Use `src/memento/` as the single package root. Keep reusable logic in the package, CLI entry points alongside that package, deployment files in `deploy/`, tests in `tests/`, and developer utilities in `tools/`.

## Python and Make workflow

Use the Makefile as the stable local and CI interface.

* `make install` -- install the project.
* `make install-dev` -- install development tools.
* `make lint` -- Ruff checks.
* `make format` -- apply formatting.
* `make format-check` -- verify formatting.
* `make typecheck` -- mandatory static typing.
* `make test` -- repeatable offline tests.
* `make coverage` -- branch coverage.
* `make check` -- required validation gate.

Prefer Make targets in docs and day-to-day work. Raw `cargo` commands are secondary and mainly useful when working only inside `rust/`.

Type all new and changed Python code. Prefer typed functions, frozen internal dataclasses and strict Pydantic models at untrusted or persisted boundaries. Apply YAGNI and keep side effects at explicit boundaries.

## Testing

* Prefer parameterised pytest cases, small fakes and in-memory protocols.
* Test public behaviour and invariants.
* Add negative coverage for authorization, path containment, malformed content, replay, stale revisions, idempotency conflicts, partial failure and recovery.
* Keep unit tests offline and repeatable.
* Mark integration, live, crash and deployment tests explicitly.
* Keep static analysis clean on the lowest supported Python, 3.12.
* Treat runtime compatibility across Python 3.12-3.14 and Piclaw/uMCP Streamable HTTP as CI and compatibility-work evidence.
* Prepare runtime model fixtures from the pinned release manifest before model-dependent work:
  ```bash
  python3 tools/prepare_runtime_models.py
  ```

## Git workflow

* Never rebase; merge or use `git pull --no-rebase`.
* Commit as `Rui Carmo <392683+rcarmo@users.noreply.github.com>`.
* Inspect status, branch and worktrees before writing.
* Do not reset, clean, stash, overwrite or commit another agent's changes.
* Use focused branches and pull requests once a remote and protected `main` workflow exist.
* Do not deploy uncommitted trees or mutable production image tags.

## Communication and documentation

Clear writing is part of correctness. A technically accurate change is not finished if its README, ADR or plan makes the behaviour hard to understand.

Before drafting or substantially editing prose, read the workspace `writing-style` skill and its reference. Apply it to READMEs, ADRs, plans, architecture notes, release notes and user-facing explanations.

* Lead with what works and why. Do not narrate commits or the order in which changes happened.
* Use concise plain English, concrete behaviour and specific numbers.
* Give each document one job: READMEs orient, ADRs record decisions, plans sequence work, contracts define exact interfaces and reports hold measurements.
* Link to detailed contracts, tests and reports instead of repeating them in narrative documents.
* Avoid audit-register prose such as "acceptance evidence", "pending operational proof" and repeated implemented/deployed disclaimers. Collect remaining gaps once.
* Avoid slogans and negative parallelism such as "X is authoritative; Y is not" when a concrete description is clearer.
* Do not repeat "canonical", "deterministic", "feature-gated" or boundary assurances through every section. State the rule once, then describe the behaviour that enforces it.
* Use `--` rather than a Unicode em dash, straight quotes, British spelling where natural and `*` for prose bullets.
* Keep headings useful. Do not add "Overview", "Introduction" or "Conclusion".
* Run an anti-pattern sweep before commit and read the result aloud. If it sounds like a compliance packet, generated product brochure or status bot, rewrite it.

Distinguish planned, implemented, deployed and live-verified behaviour where that distinction changes a reader's decision. Do not turn every paragraph into a status label, and do not present roadmap items as current capabilities.

## Completion gate

Treat a change as complete only when you followed the applicable instructions, tested security and failure paths, kept documentation aligned with implementation, and passed `make check`, `make typecheck` and `git diff --check`. Packaging changes must also pass wheel build and clean installation. Golden fixture generation is intentionally outside the standard check path unless the repository grows an explicit target that makes it practical and reliable.
