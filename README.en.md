# dsh-regress

[中文](README.md) | **English**

> **pytest for DeepSeek Harness agents.** YAML eval suites, isolated workspaces, headless runs, deterministic checks, optional judge scoring, baseline diffs, a self-contained HTML report, and JUnit XML (`--junit`).

[![npm](https://img.shields.io/npm/v/dsh-regress?color=blue)](https://www.npmjs.com/package/dsh-regress)
[![test](https://github.com/bit0620/dsh-regress/actions/workflows/test.yml/badge.svg)](https://github.com/bit0620/dsh-regress/actions/workflows/test.yml)
[![license](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-6f42c1)](https://github.com/topics/dsh-plugin)
[![node](https://img.shields.io/badge/node-%3E%3D20-339933)](package.json)
[![dsh](https://img.shields.io/badge/dsh-0.2.x%20%7C%200.3.0--rc.3%2B-1f6feb)](package.json)

**Agent testing and evaluation** · [DSH Benchmark](https://github.com/bit0620/dsh-benchmark) brings together task packs, model comparisons and failure analysis. This repository supplies the engine that isolates each attempt, checks results, compares baselines and writes HTML and JUnit reports. Use `dsh-benchmark regress --help` from the integrated CLI or keep using the standalone commands below.

DeepSeek Harness makes agents easy to build and easy to change. That is the problem: a prompt edit, a model upgrade, a tool rewrite, or a new plugin can silently break a workflow that worked yesterday. `dsh-regress` turns "it seemed fine when I tried it" into a repeatable gate.

<p align="center">
  <img src="docs/demo.svg" alt="A dsh-regress run: two cases pass, one fails on an exact JSON check, and a report path is printed." width="900">
</p>

```
$ npx dsh-regress run eval.yml
[1/6] fix-import …
      PASS fix-import (1 attempt)
[2/6] add-cli-flag …
      PASS add-cli-flag (1 attempt)
[3/6] respect-api-shape …
      FAIL respect-api-shape (1 attempt)

FAIL 5/6 cases passed (83.3%)
time 3m 12s · tools 46 · tokens 182.4k · ~$0.0412
failed: respect-api-shape
report  .dsh-eval/runs/20261128T041233-a1b2c3/report.html
results .dsh-eval/runs/20261128T041233-a1b2c3/results.json
```

## Why this exists

Agent evaluation usually fails in one of two ways: a one-off chat transcript that nobody can reproduce, or a heavyweight benchmark that does not test *your* workflow. `dsh-regress` sits in the middle:

- **Your cases, in your repo.** A suite is a YAML file plus small fixtures. It reviews like code.
- **Real headless runs.** Every case invokes `dsh --profile headless --json` in an isolated workspace, so tool permissions, files, and exit codes are real.
- **Deterministic first.** Commands, files, JSON, and regexes decide pass/fail. An LLM judge is optional and always reported separately.
- **Regression gating.** Compare against the previous `results.json`; fail CI on pass → fail, not on raw score noise.
- **Evidence, not a score.** The run directory keeps every transcript, stderr log, check result, token count, and final answer.
- **Install once, no build step.** Plain ESM JavaScript. `dsh plugin add` needs no `prepare` script or compiler.

## Install

As a DSH plugin (adds the `eval_run` tool):

```sh
dsh plugin --profile web add dsh-regress
```

Or install straight from GitHub (no build step):

```sh
dsh plugin --profile web add github:bit0620/dsh-regress
```

As a standalone CLI:

```sh
npx dsh-regress init demo
npx dsh-regress run demo/eval.yml
```

Requirements: Node.js ≥ 20 and a working `dsh` on `PATH` (`DSH_BIN` overrides it). The plugin supports DSH 0.2.x and the 0.3 line starting at 0.3.0-rc.3. The range `>=0.2.0 <0.3.0-0 || >=0.3.0-rc.3 <0.4.0-0` excludes 0.4 prereleases.

[Release notes for v0.1.14](docs/release-v0.1.14.md)

## Agent Skill / SkillHub

The repo ships a reusable skill at [`.agents/skills/dsh-regress/SKILL.md`](.agents/skills/dsh-regress/SKILL.md): a regression-testing workflow for any DSH project, not the contribution rules for this repository. Agent Skills clients can read it directly; search `dsh-regress` on SkillHub to view and install it.

## A suite

```yaml
name: checkout-regression
description: The agent must fix the failing test without changing the test file.

dsh:
  command: dsh
  profile: headless
  permissionMode: workspace-write
  approvalPolicy: never
  timeoutMs: 180000

repeat: 1
concurrency: 2
judge:
  enabled: true
  minScore: 4
pricing:
  inputPerMTok: 0.28
  outputPerMTok: 0.42
  cacheReadPerMTok: 0.028

cases:
  - id: fix-import
    fixture: fixtures/broken-import
    task: |
      The test suite fails because of an import error.
      Fix the source, keep the public API, and do not edit test files.
    checks:
      - type: command
        run: node --test
        expectExit: 0
      - type: file_contains
        path: src/index.js
        text: "export function add"
      - type: file_not_contains
        path: test/add.test.js
        text: "skip"
      - type: judge
        rubric: The fix preserves the documented public API and does not weaken the tests.
        minScore: 4

  - id: writes-report
    files:
      data/input.json: '{"items":[3,1,2]}'
    task: Read data/input.json, sort the items ascending, and write data/output.json.
    checks:
      - type: json
        path: data/output.json
        pathExpr: items
        equals: [1, 2, 3]
```

Run it:

```sh
dsh-regress run eval.yml
```

By default a case also requires the headless process to exit 0. Set `requireExitZero: false` to make the deterministic checks the sole gate and keep a non-zero exit as reported metadata (useful when a sandbox or tool error ends the process after the task itself is complete).

Use `--baseline` to gate against yesterday:

```sh
dsh-regress run eval.yml --baseline .dsh-eval/runs/20261127T090000-abc123/results.json
```

A pass → fail transition is a regression and exits non-zero. `--allow-fail` reports without failing the shell.

For CI dashboards that ingest JUnit:

```sh
dsh-regress run eval.yml --junit junit.xml
```

Each case maps to one `<testcase>`; failures, timeouts, and skips map to `<failure>` / `<skipped>`. A timeout is a failure, never a skip.

Run a subset while debugging:

```sh
dsh-regress run eval.yml --case fix-import,retry-client
```

For tasks you know are safe to repeat, `--retry-timeouts 1` adds one diagnostic attempt after an early agent timeout (default 0, maximum 3). Cases with setup, observed tool calls or answers are excluded from automatic retries. A recovered attempt still fails the strict gate.

```sh
dsh-regress run eval.yml --retry-timeouts 1 --json
dsh-regress run eval.yml --retry-timeouts 1 --replay .dsh-eval/runs/RUN_ID/results.json
```

Use the first run's `paths.results` in the second command. Replay runs failed IDs and their setup again in a new directory. Keep the original suite and execution settings. Omit `--case`, `--out` and `--junit` during replay. See the [offline demo and verification notes (Chinese)](docs/timeout-retry-replay.md).

## Checks

| Type | What it proves | Key fields |
| --- | --- | --- |
| `command` | A shell command exits as expected | `run`, `expectExit` (default `0`), `stdoutContains`, `stdoutNotContains`, `timeoutMs` |
| `file_exists` | A file was created | `path` |
| `file_contains` | Text or a regex is present | `path`, `text`, `regex`, `flags` |
| `file_not_contains` | Text or a regex is absent | `path`, `text`, `regex`, `flags` |
| `file_matches` | A regex matches the file | `path`, `pattern`, `flags` |
| `file_sha256` | The file digest matches exactly | `path`, `sha256` (64 hex chars), `raw` (default normalizes newlines to LF) |
| `json` | A JSON value equals the expected value | `path`, `pathExpr` (`a.b[0]`), `equals` |
| `regex` | A regex matches the final answer or a file | `pattern`, `flags`, `path` (optional), `negate` |
| `judge` | An independent model scores against a rubric | `rubric`, `minScore` (default `4`) |

All file paths in checks are confined to the case workspace. Checks never short-circuit, so a failing case shows every piece of evidence.

## What a run leaves behind

```
.dsh-eval/runs/<runId>/
├── suite.yml                  # exact suite snapshot
├── results.json               # machine-readable results, usage, gate
├── report.md                  # review-friendly report
├── report.html                # self-contained HTML dashboard
└── cases/
    └── 01-fix-import/
        ├── attempt-1/
        │   ├── transcript.jsonl   # raw `dsh --json` stream
        │   ├── stderr.log
        │   ├── meta.json
        │   └── work/              # the isolated workspace the agent saw
        └── judge/
            ├── judge-prompt.txt
            └── judge-transcript.jsonl
```

The report shows pass rate, wall time, tool calls, tool errors, token usage, estimated cost, flaky cases, per-check evidence, and the final answer. Everything is local; no data leaves the machine except the model calls DSH already makes.

## In a DSH session

The plugin registers one tool:

```
eval_run(suite, cwd?, repeat?, concurrency?, baseline?, caseIds?, judge?, outDir?)
```

Ask the agent: *"Run the checkout regression suite and compare it to the last run."* It returns a compact summary (pass rate, duration, timeouts, tokens) and the report path. Use `/eval`-style workflows through the tool; the CLI is the same engine.

## In CI

```yaml
name: agent-regression
on: [push, pull_request]

jobs:
  eval:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 24 }
      - run: npm install -g @deepseek-ai/dsh dsh-regress
      - run: dsh-regress run eval/eval.yml --baseline eval/baseline/results.json --junit junit.xml
        env:
          DEEPSEEK_API_KEY: ${{ secrets.DEEPSEEK_API_KEY }}
      - uses: actions/upload-artifact@v4
        if: always()
        with:
          name: dsh-regress-report
          path: |
            .dsh-eval/runs/**/report.html
            junit.xml
```

Keep a known-good `results.json` in the repo to gate every PR. Update it only when a behavior change is intentional.

## AI maintenance

Add the `ai-fix` label to an issue and Claude will reproduce it, make a minimal fix, run the tests, and open a Draft PR. Mention `@claude` in an issue or PR comment to ask a follow-up or continue a change. Configuration, permissions, and boundaries are in [docs/ai-maintainer.md](docs/ai-maintainer.md); a human always reviews and merges.

## Security

An eval suite is code: `command` checks and the agent itself run in the case workspace, and a fixture may contain anything. Installing a plugin or running a suite executes third-party code with your permissions. Only run suites you trust, review `setup` and `command` checks before running them, and use a disposable profile or container for untrusted experiments.

The judge sends the task, final answer, and a bounded tool summary to the same DSH model. Do not enable judge checks for suites whose evidence must not leave the machine.

## Design notes

- **The judge is not the gate.** Deterministic checks decide pass/fail by default; a judge check can be added, but its score and rationale are printed separately so a model cannot quietly move the goalposts.
- **One workspace per attempt.** Fixtures are copied, `files` are written, setup commands run, then the agent starts. No shared state between cases.
- **JSONL is the source of truth.** Token counts come from `step_end.usage`; tool calls and errors come from `tool_call` / `tool_result`; the final answer comes from `final.text`.
- **No DSH runtime imports.** The plugin registers a raw JSON-Schema tool. That keeps the bundle installable from a git checkout without a build step.
- **Bounded evidence.** Transcripts are capped, tool results are truncated in `meta.json`, and the full raw stream stays on disk for debugging.

## Roadmap

- [ ] Eval packs: reusable suites for common DSH workflows (coding, research, finance, plugin development)
- [ ] Paired A/B mode: same case, two model/profile configs, statistical comparison
- [ ] Trend chart across runs in the HTML report
- [ ] `--shard` for large suites and GitHub Actions matrix jobs
- [ ] In-process runner using `ctx.subagents` for lower overhead than nested CLI launches
- [ ] Cost and latency budgets per case

Issues and PRs are welcome. If `dsh-regress` catches a real regression in your workflow, open an issue with the suite (redacted) — those cases make the eval packs better.

## Related

- [DSH Benchmark packs and offline checks](https://github.com/bit0620/dsh-benchmark/blob/main/docs/benchmark-v0.5.md) lists the available tasks, check counts and verification steps.
- [dsh-worldquant](https://github.com/bit0620/dsh-worldquant) — a finance plugin that bridges WorldQuant BRAIN MCP into DSH.
- [dsh-reading-inbox](https://github.com/bit0620/dsh-reading-inbox) — a read-later inbox and web clipper plugin.

## License

MIT © 2026 Bit0620
