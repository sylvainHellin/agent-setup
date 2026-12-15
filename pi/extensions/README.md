# pi extensions

Extensions for [pi](https://github.com/earendil-works/pi), written in TypeScript and loaded by pi without a build step.
pi auto-discovers its user extensions folder, `~/.pi/agent/extensions/` (or `$PI_CODING_AGENT_DIR/extensions/`), and loads every top-level `.ts` file and every subfolder with an `index.ts`; `plan/` and `shared/` have none and hold helpers only.
To install everything, link this folder there with `ln -s <agent-setup>/pi/extensions ~/.pi/agent/extensions`, or copy it; for a single project, use `<project>/.pi/extensions/` instead.
Do not also list the folder under `extensions` in `settings.json`, or every extension loads twice.
To pick only some, copy them together with `shared/`, `plan/` and `smart-compact/`, since other extensions import from those by relative path.
The folder holds 29 extensions.
Then add the npm packages from [`../settings.example.json`](../settings.example.json) to the `packages` list of `~/.pi/agent/settings.json` and restart pi or run `/reload`.

| Name | What it does | Depends on |
|---|---|---|
| `tidemark-inbox/` | Holds one SSE stream per session to the Tidemark server and queues a page's comment export as a follow-up when the page's Send to agent targets this session; off in subagents started by the `agent` CLI; `npm test`. | `shared/agent-child.ts`; the [Tidemark](https://github.com/sylvainHellin/tidemark) server (`base_url` in its `config.toml`, else `TIDEMARK_URL`), silent without either |
| `annotate.ts` | `/annotate` opens the latest answers (`/annotate N` one answer, `/annotate <path>` a file) in a TUI overlay for line and general comments, which stay editable and deletable and are typed in a vim input, then sends them back as one message. | `plan/`, `shared/session-answers.ts`, `shared/tool-path.ts`, `smart-compact/src/prompts.ts`; optional `pi-vim` for the vim input |
| `bash-mode/` | Owns `bash`: in normal pi the built-in with a 300 s kill timeout; in the bash mode (`pi --bash`, `/bash-mode` to toggle, every new session with `PI_BASH_MODE_DEFAULT=1` unless `pi --normal`, restored on resume) only `bash` and `read` are declared, a command still running at its timeout (default 120 s) goes on in the background and reports its exit as a message, output is cut to 8 KB around a pointer to the full log, and the system prompt names the CLIs that replace the other tools; `npm test`. | `bin/edt`, `bin/wr`, `bin/py` and the `agent` CLI of `session-channel/` on the PATH (see below); `local-bash-cap/src/cap.ts`, `shared/oom-first.ts`, `hide-declarations.ts`; optional `web`, `doc`, Rex |
| `branch.ts` | `/branch [name]` forks the session into a new Rex tab beside this one for a side quest, labelled with the name; the tab closes when the fork's pi exits. | `shared/rex-tab.ts`; [Rex](https://www.superlogical.com/rex/docs/installation) |
| `compact-tools/` | Tool calls as one row with no box or background: a status mark (`○` running, `✓` done, `✗` failed), the tool, the first line of the call, then the size and duration of the result; a running or failed call keeps its last four output lines; the expand key (`ctrl+o`) or a click shows the tool's own full view; `npm test`. | |
| `diff.ts` | `/diff` (`--staged`, `<commit>`) reviews the git working tree in a file list and diff viewer with inline comments. | `shared/diff-utils.ts`, `shared/notify.ts`; git; optional `$EDITOR`, tuicr |
| `editor-frame/` | Rounded box around the prompt editor in the colour of the thinking level, wrapping whichever editor is installed; pi-vim's mode shows as a plain word in the bottom border; `npm test`. | optional `pi-vim` (its `getModeLabel`) |
| `footer/` | One-row footer in the terminal's ANSI palette, so it follows the terminal or Rex theme: model and thinking level, path and git state, session name, mode indicators, then the tokens in the context; other extensions add segments through a registry on `globalThis`, such as a plan-usage `limits` segment. | |
| `guardrails.ts` | Hard-blocks bare `pip install` and unrecoverable git operations (`reset --hard`, `clean -f`, `checkout --`, `restore`), asks before package installs and destructive commands (`rm -r`, `rsync --delete`, `git push --force`, `wt remove --force`, disk tools, ...), and blocks them in unattended runs; an `rm` under `/tmp`, `/var/tmp` or `$TMPDIR` passes; a command that needs approval must open with a one-line `#` comment saying what it does and why, shown in the prompt, and do one thing; a lone file write from a quoted heredoc is not read as shell; `node --test shared/tests/*.test.ts`. | `shared/guardrail-rules.ts`, `shared/command-explanation.ts`, `shared/quiet-ui.ts` |
| `hide-declarations.ts` | Leaves rarely used tools (`smart_compact`, `prune`) out of every request while they stay callable; edit `HIDDEN` to taste. | the messages of `smart-compact/` and `prune/` that name the hidden tools |
| `local-bash-cap/` | Cuts a `bash` result to 8 KB (head and tail around a pointer to the full log) when the session's model runs locally (`LOCAL_PROVIDERS`, `omlx` by default), where every token of a long result costs prefill time; `npm test`. | |
| `narrow/` | Below 60 terminal columns, such as a phone, the transcript turns compact: thinking hidden, Markdown tables as nested lists, tool calls cut to two lines, tool results hidden unless they failed or are expanded; decided per render, so it follows the pane width live; `npm test`. | |
| `notify.ts` | Desktop notification and terminal bell when a turn ends; silent in a subagent started by the `agent` CLI, whose lead gets the report. | `shared/notify.ts`, `shared/agent-child.ts`; optional terminal-notifier on macOS |
| `orchestrator/` | `/orchestrator [off]` turns the session into a dispatcher that delegates reading, research and edits to subagents started with `agent run`. | the `agent` CLI of `session-channel/`; role files in `../agents/`; `footer/` for the indicator |
| `plan-mode/` | `/plan-mode [off]` holds the session in read-only planning: explore, ask only what the evidence leaves open, write a plan page or file, stop. | `footer/` for the indicator; optional `tidemark` skill for the plan page; `annotate.ts` to review a markdown plan; optional `agent` CLI for a research subagent |
| `prefer-read.ts` | Blocks `cat`, `sed -n`, `head` and `tail` file reads in bash and tells the agent to use `read`; off in the bash mode, which reads text through bash. | |
| `prune/` | `/prune` copies the branch into a new, reduced session without an LLM summary; the `prune` tool does the same in place; above 120k tokens the extension prunes on its own at a seam such as a turn end or a commit (`PI_AUTO_PRUNE=0` turns it off); thinking is stripped on a cold cache or with a prune; the automatic threshold drops to 80k for a locally run model (`LOCAL_PROVIDERS` in `src/auto-config.ts`), whose cost is prefill time; `npm test`. | `smart-compact/src/prompts.ts`, `shared/agent-child.ts` |
| `python-repl/` | `python` tool backed by a persistent IPython kernel per session (polars, pandas, duckdb, matplotlib, ...), with `PI_SESSION_ID` and `PI_SESSION_FILE` set as for `bash`; `/python-reset`; on Linux the kernel is the first process the OOM killer takes, before pi. | uv, `shared/oom-first.ts` |
| `redraw.ts` | `/redraw` forces a full TUI repaint after a resize leaves stray characters. | |
| `review.ts` | `/review` lists every file the agent edited in this session, from the session log, with diffs and inline comments to send back. | `shared/diff-utils.ts`, `shared/tool-path.ts`; pbcopy, wl-copy, xclip or xsel for copying |
| `safe-write.ts` | `write` refuses to overwrite an existing file and points the agent to `edit`; in the bash mode, `wr <path>` and a plain `>` onto an existing file are refused the same way and point to `edt`. | `shared/bash-write-targets.ts`, `shared/tool-path.ts` |
| `session-channel/` | The `sessions` tool lists the other live pi sessions on this machine, reads the last turns of one, and sends one a message through its inbox, framed as a peer's; a message steers into a busy session and starts a turn in an idle one, except for a reply or past 3 wake-ups per sender in 10 minutes; registry and inboxes in `~/.pi/agent/session-channel/` (`PI_SESSION_CHANNEL_DIR` overrides). `agent.ts` is the `agent` CLI (`bin/agent` on the PATH): `agent run <role> "<task>"` starts a subagent with a role from `../agents/` as a separate pi process in a background Rex tab and posts its exit and report to the lead as a message that starts a turn; `agent alarm`, `agent msg`, `agent ls`, `agent watch`, `agent sessions` and `agent read` cover the rest (`agent --help`); in a Rex pane each child gets a status record; `npm test`. | Node 22.18 or later (runs `.ts` directly); [Rex](https://www.superlogical.com/rex/docs/installation) for `agent run` and `agent alarm` |
| `session-name-date.ts` | Prefixes every session name with today's date unless it already starts with one. | |
| `smart-compact/` | Escalating reminders past a token boundary; the agent compacts itself with the `smart_compact` tool and its own handoff, saved under `.agents/handoff/`; the reminders stay quiet while the automatic prune of `prune/` runs, until it stops paying, and never reach a subagent started by the `agent` CLI; `/smart-compact`, `/smart-boundary`. | `prune/src/estimate.ts`, `prune/src/auto-config.ts`, `shared/agent-child.ts`; vendored fork of dasomji/pi-smart-compact (MIT, `smart-compact/LICENSE`) |
| `static-indicator.ts` | Replaces the animated spinner with a static glyph, which removes a repaint timer of 12.5 frames per second; `/spinner` toggles. | |
| `thinking-picker.ts` | Ctrl+S in the editor opens pi's `/thinking` picker, as in Amp's CLI; copy [`../keybindings.json`](../keybindings.json) to `~/.pi/agent/keybindings.json`, which moves pi's own Ctrl+S picker bindings to Ctrl+Shift+S so startup reports no conflict. | `../keybindings.json` |
| `thoughtdag.ts` | `/thoughtdag` opens the session tree in the ThoughtDAG desktop app. | ThoughtDAG |
| `tool-call-repair.ts` | Repairs orphaned tool calls in the outgoing context before each request; `/repair` trims a broken tail from the branch. | |
| `worktrunk.ts` | Marks the branch as working or waiting in `wt list` on agent start, settle and shutdown, except in a repo without a remote; a fork of the file `wt config plugins pi install` writes, so after a `wt` upgrade its output is diffed by hand instead of installed. | `wt` and `git` CLIs, silent without them |

`plan/` holds the review overlay used by `annotate.ts`.
`shared/` holds code used by several extensions: diff rendering, notifications, path resolution, the quiet spinner for prompts, the guardrail rules and the bash write targets, the Rex tab placement used by `branch.ts`, and the check that recognises a subagent started by the `agent` CLI; its tests are in `shared/tests/`.

## Highlights

- `prune/` and `smart-compact/` manage a long session's context without a lossy LLM summary: prune keeps every message and cuts tool output to pointers, on its own at a seam once the context grows, and smart-compact lets the agent pick the moment to compact and write its own handoff.
- `annotate.ts` with `plan-mode/` gives a review loop: plan in read-only mode, comment on the plan or any answer line by line in an overlay, and the comments come back as one message.
- `review.ts` and `diff.ts` review the agent's edits inside pi with inline comments, from the session log or from git.
- `orchestrator/` keeps the main context small on long tasks by delegating to subagents, which the `agent` CLI of `session-channel/` starts as separate pi processes in Rex tabs, waking the lead when each one ends.
- `bash-mode/` cuts the toolset to `bash` and `read`, moves a command still running after 120 s to the background and caps the output at 8 KB, and `compact-tools/` shows each of those calls as one row.
- `python-repl/` keeps data loaded between calls, so an analysis does not re-parse its input in every bash heredoc.
- `guardrails.ts`, `safe-write.ts` and `prefer-read.ts` catch the destructive, overwriting and wasteful tool calls agents make most often, and a command that needs approval arrives with a one-line explanation of what it does and why.

## Settings

[`../settings.example.json`](../settings.example.json) is a starting point for `~/.pi/agent/settings.json`: the one npm package (`pi-vim` for a vim editor mode, optional), pi's native auto-compaction left on as the failsafe behind `smart-compact/`, `codemode` enabled, and a few interface defaults.
It merges into an existing settings file rather than replacing it; provider and model settings stay untouched.
Subagents need no package: the `agent` CLI of `session-channel/` starts each one as a separate pi process with a role file from [`../agents/`](../agents/), which the CLI reads from `~/.pi/agent/agents/` (a project's `.pi/agents/` first).

## Commands on the PATH

The `agent` CLI and the bash mode's helpers are plain scripts; link them into a folder on the PATH:

```sh
ln -s ~/.pi/agent/extensions/session-channel/bin/agent ~/.local/bin/agent
for f in edt wr py; do ln -s ~/.pi/agent/extensions/bash-mode/bin/$f ~/.local/bin/$f; done
```

- `agent` runs `session-channel/agent.ts` with Node 22.18 or later, the first release that runs TypeScript without a flag; `agent --help` prints the usage.
- `edt <path>` applies exact search-and-replace blocks read from stdin and prints the diff; `wr <path>` writes stdin to a new file and refuses an existing one (Node).
- `py '<code>'` runs Python in an IPython kernel kept per pi session (`PI_SESSION_ID`), so loaded data survives between calls; it starts the kernel through `uv`.

## Typecheck and tests

pi loads the extensions without `node_modules`; typechecking needs a link to the `node_modules` folder of pi's own install, which the pi.dev installer puts under `~/.pi/agent/install/releases/<version>/`.

```sh
cd pi/extensions
ln -s ~/.pi/agent/install/releases/"$(cat ~/.pi/agent/install/current-version)"/node_modules node_modules
pnpm --package=typescript dlx tsc -p . --noEmit
node --test shared/tests/*.test.ts
(cd prune && node --import ./tests/ts-resolve.mjs --test tests/*.test.ts)
(cd narrow && npm test)
(cd tidemark-inbox && npm test)
(cd compact-tools && npm test)
(cd editor-frame && npm test)
(cd smart-compact && pnpm install && pnpm test)
(cd session-channel && npm test)
(cd local-bash-cap && npm test)
(cd bash-mode && npm test)
```

`bash-mode/` runs its tests with the vitest that `smart-compact/` installs.

## Not included

- A custom model provider, tied to a personal subscription setup.
- A plan-usage footer segment, which reads its data through that provider.
- A personal startup header.
- A review of `/annotate` in nvim instead of the overlay, which needs a personal nvim annotations plugin.
- A mail-draft review command, tied to a personal mail setup.
- A file-sync hook for a personal folder convention.
- A command that moves a session between two personal machines, and the cross-machine part of `session-channel/` (listing, reading and messaging sessions on another machine over ssh).
- A hook that drops a symlinked second copy of the global `AGENTS.md` from the prompt, a workaround for one personal folder layout.
