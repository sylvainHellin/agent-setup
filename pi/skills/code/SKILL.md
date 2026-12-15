---
name: code
description: "Load before writing or changing code in any repo (Python, uv, JS, pnpm, venvs, dependencies, git worktrees, wt, parallel branches), and before reviewing a diff, dispatching reviewers or triaging their findings."
---
# Code

Defaults for working in any repo; a repo's own AGENTS.md or CLAUDE.md overrides them.

## Python and JavaScript

- Python goes through `uv`: `uv run` for scripts and tools, `uv add` for dependencies, `uv init` for a new project, `uv venv` when a bare environment is needed.
  Never call `python` or `pip` directly; a one-off script with a dependency runs as `uv run --with <pkg> script.py`.
- The project venv is `.venv/` at the repo root, created and kept in sync by `uv`; never activate it by hand, since `uv run` picks it up.
- JavaScript and TypeScript go through `pnpm` (`pnpm add`, `pnpm install`, `pnpm dlx`), never `npm` or `npx`.
- Installs and dependency changes hit the approval prompt of `extensions/guardrails.ts`, so batch them into one call.

## Tests first

- Every code change that adds or alters behaviour starts with a test that fails for the right reason, then the code that makes it pass; a bug report, the user's or an agent's own, starts with a test that reproduces it.
- List the behaviours to cover, most important first, then go one at a time: one failing test, just enough code to pass it, then the next test.
  A batch of tests written ahead of the code checks behaviour the agent imagined instead of behaviour it saw.
- Commit the first failing test on its own with its failing output in the commit message, so a reviewer can rerun it on that commit; the branch then merges with `--squash`, which keeps main green.
  A reproduction that cannot be written goes back as a finding instead of a guessed fix.
- Once the tests pass, clean up duplication, names and structure with every test kept green, then run the full suite.
- Tests call the public interface (function, CLI, endpoint) and check what it returns or does; they mock only what crosses the system boundary (network, model APIs, clock), never the code's own modules, so a refactor that keeps the behaviour keeps them green.
- A test earns its place only when a plausible wrong implementation fails it: name the likely mistake, then pick an input where the wrong and right answers differ (asymmetric values, both sides of a boundary), with the expected value derived independently of the code.
- LLM or VLM behaviour (extraction, prompts) is tested on a small fixed eval set with a pass threshold, or on recorded model responses, never with exact asserts on live output.
- The fix never edits, skips, deletes or loosens another test, and the new test stays in the suite as a regression test.
- A repo without a test suite gets a minimal one (pytest, `cargo test`, vitest) with the first change that needs it.
- Exempt: docs, configuration, figures, throwaway scripts under `/tmp`, pure refactors already covered by tests, and spikes that only test whether an idea works, kept on their own branch or folder until they become real code and get their tests.

## Before reporting

- Run the narrowest check that exercises the change (the test, a typecheck, the program itself) before calling it done; a check that could not run is reported as not verified, never as passing.
- A change to how a UI looks is checked on a rendered screenshot, inspected before reporting and shown in the reply.

## Worktrees

- Every code change starts in its own git worktree, never in the main checkout; worktrees are managed by Worktrunk (`wt`, docs at https://worktrunk.dev), whose user config, with each repo's setup hook, is `~/.config/worktrunk/config.toml`.
- `wt switch --create <branch>` makes the sibling worktree `<repo>.<branch>` and runs the repo's setup hook (ignored files copied, dependencies synced); an agent adds `--no-cd` and then works with absolute paths or `wt -C <path>`.
- Commits stay on the branch until `git pull --rebase --autostash` in the main checkout and `wt -C <worktree> merge main`, which rebases, fast-forwards main, removes the worktree and deletes the branch; `git push` from the main checkout follows.
  `wt merge` first commits everything left in the worktree, untracked files included, so `git status --short` there must be empty before it runs; a symlink a worker made to borrow main's `node_modules` would otherwise land on main.
  With squash off in the config, pass `--squash` when a fix should land as one commit or the branch holds a failing-test commit.
- `wt list` shows every worktree with its changes, commits ahead and running agents; `wt remove` drops an abandoned one, and `-D` (unmerged branch) or `-f` (uncommitted changes) deserves the same care as any destructive git command.
- A repo with heavy ignored state (build trees, `node_modules`, `.env`, dev databases) gets a `[projects."<host>/<owner>/<repo>"]` entry in that config before its first parallel task.

## Review

Before the merge into main, the diff gets a fresh reviewer (a pair when a second model family is configured), each given the worktree, the goal and the acceptance criteria; how to dispatch it is in the `agents` skill's `subagents/SKILL.md`.
Before reviewing a diff, dispatching reviewer subagents or triaging their findings, read `review/SKILL.md`: it carries the admission gates and the separate bar for calling a finding blocking.
