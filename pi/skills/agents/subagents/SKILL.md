# subagents

A subagent is a separate pi process with its own tools, system prompt, model and thinking level, set by its role file.
The `agent` CLI starts it from bash (`agent --help`; the code is `extensions/session-channel/` in this repo).
The roles are the files in `~/.pi/agent/agents/`: `scout` (fast read-only codebase scout), `researcher` (web research), `reviewer` (read-only code review) and `worker` (implementation).
A task is self-contained, since the child has not seen this conversation, and a child's results are not shown to the user, so summarize them in the reply.

## Starting a child

- `agent run <role> "<task>"` starts a headless `pi -p` in a background tab of the Rex session `agents` and prints the child's name, its Rex block and its report path, `/var/tmp/agents/<lead short id>/<name>.md`; the report is the child's final message.
  `--model`, `--thinking`, `--cwd`, `--name` and `--alarm 30m` are optional.
- The child's exit, crash or kill included, arrives as a message that starts a turn, with its exit code and report.
  Never poll or sleep while a child runs; continue with other work or end the turn until the message arrives.
- A print-mode lead (`pi -p`, JSON mode included) is never woken by that message, since it does not register with the session channel: a print run that needs a subagent's result does the work itself instead of ending its turn to wait.
- `agent ls` lists this session's children and alarms with state, exit code and report; `agent read <name>` prints a child's last turns, running or ended, and `rex block capture -b <block>` its live screen.
- From a plain shell (no `PI_SESSION_ID`), `agent ls` (or `agent ls --all [--json]` anywhere) lists every lead's children on the machine, running first, then those ended in the last 24 hours; `agent watch <name>` follows a child live (header, last turns, then its session as it grows, `q` quits).
  A bare name means this lead's child, else the most recent of that name; `<lead short id>/<name>` or `--session <lead id>` picks one.
- `--interactive` opens a pi in a background tab of the lead's own Rex session (`agents` for a lead outside Rex) to watch and steer with `agent msg <name> "<text>"`; it ends with its report as its last message.
  Its wrapper closes it after one hour at rest (`AGENT_IDLE_CLOSE`), and the exit message says so.
- `agent msg <name> "<text>"` to a running headless child reaches it before its next model call, as a steer into its run; a message that lands between runs waits for the next one.
  A child expected to run longer than about 15 minutes must be steerable that way, and every child is.
- `agent msg <name> "<text>"` to a child that has ended (done, closed, killed, crashed) restarts it on its own pi session with the same role, model and cwd and the text as its prompt; it reports on exit again and counts against the heavy limit.
- `agent alarm 30m "<text>"` wakes the lead later, to check on a child that may hang; `agent msg`, `agent sessions` and `agent read` also reach other live pi sessions on the machine.
- At most three heavy children (any role but `scout`, `researcher` and `recall`) run at once per lead; the light roles have no limit.
- Children start no subagents, so a skill step that dispatches a reviewer (the `writing` skill's fresh-eyes pass) never runs inside a worker; the lead dispatches that reviewer after the worker returns.
- Never repeat searches or reads you delegated; wait for the child's report instead.
- A worker edits and commits in the checkout it is given.
  For code, the lead runs `wt switch --create <branch> --no-cd`, starts the worker with `--cwd <worktree>` and names the absolute path in the task, and merges with `wt -C <worktree> merge main` after review.
- Two workers that commit to one checkout see each other's uncommitted edits; run them in sequence, or give each its own worktree.
- A worker that ends in an error leaves its edits uncommitted in its checkout; read `git status` there and `agent read <name>` to recover its state before redispatching.
- In Rex, an interactive lead's tab carries one status record per child (`agent/<name>`: working with its task, then idle with its exit), and the lead reads "waiting on <names>" while it rests with children still running.
- The user watches a child in its Rex tab, labelled `<name> (<lead title or short id>)`, and stops one with `rex block close <block>`; its exit message still reaches the lead.

## Role files

- Role files live in `~/.pi/agent/agents/<name>.md`, with a project's `.pi/agents/` as override; frontmatter is authoritative for model and thinking.
  A child starts in the bash mode (`extensions/bash-mode/`) whatever the role's `tools:` lists, so it works with `bash` and `read`.
- `worker` gets a fresh pi's own system prompt (SYSTEM.md, the AGENTS.md files, the skills) with its role appended (`prompt_mode: append`), not the lead's live prompt or mode, while `reviewer`, `scout` and `researcher` run standalone prompts, so anything a child must know from the lead's session goes into the task.
- A role file's `max_turns` and `exclude_extensions` are not applied (pi has no flags for them).

## Pre-install dependencies before dispatching

Detached subagents run headless, so an approval hook firing inside one, a `pnpm add` or any package or tool install, stalls the job until a human happens to look.
Resolve a work unit's dependencies in the main session where the user sees and clears the hook, then state in the prompt that installs are out of scope.
A child that still finds a dependency missing reports the package and the reason instead of installing it.
A sign-in stalls a child the same way: one that lands on a login page finishes what it can and reports `login needed` instead of waiting; the main session asks the user to log in and redispatches.

## Name the artifact destination

A child resolves relative paths against its working directory, and a prompt naming no destination lets it pick the project root.
Every dispatch that produces a file carries its exact destination, since the child cannot see this skill:

- `.agents/research/<YYYY-MM-DD-topic>.md` for research notes, scouting reports and evidence dumps
- `.agents/handoff/<YYYY-MM-DD_slug>.md` for handoffs and synthesis summaries
- `.agents/workflow/<slug>/` for multi-step scratch and tracking files

For an advisory or review pass that should persist nothing, say so: report in the final message, create no files.
`.agents/` is gitignored, so these artifacts stay out of version control by design.

## Check with fresh eyes

An agent's self-report that its own work is done is not evidence.
When an agent writes or edits files, check the actual changes before reporting the work as done.
Dispatch a separate `reviewer` with a task-specific angle: acceptance criteria with pass/fail evidence, or a security angle covering injection, authz gaps, secret handling and unsafe input.
Give it the diff or commit range and the unit's contract, never the worker's report or a summary of it, which anchor the reviewer on the claim it should test.
When a second model family is configured, run it as a pair: two `agent run reviewer "<task>"` calls in the same turn with the identical task, one on its default model, one with `--model <provider>/<model>` from the other family.
Merge the two reports, judge each finding once against the blocking bar, and note which model raised it.
To see over time what the second family adds, append one line per review to a log such as `.agents/research/reviewer-comparison.jsonl`:
`{"date":"YYYY-MM-DD","repo":"<name>","unit":"<one line>","kind":"code|plan","a_only":N,"b_only":N,"both":N,"acted_on":{"a_only":N,"b_only":N,"both":N}}`
Load the `code/review` skill first and tell the reviewer in its prompt to read `~/.agents/skills/code/review/SKILL.md`, since a child cannot see the parent's loaded skills.

## Orchestrator mode

When the task is large enough that the main session's context is the scarce resource, read `orchestrator-mode.md` before dispatching anything.
