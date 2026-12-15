---
name: agents
description: "Load for the agent setup: pi, Rex, terminals, AGENTS.md, CLAUDE.md, skills, extensions, prompts, settings; and before delegating to subagents (the agent CLI) or orchestrator mode."
---
# Agents

How the agent and tool setup is configured and extended, and how the agent delegates.

## Goals

The setup has three goals.

- Low friction: as convenient as possible to use, so the user keeps their flow.
- Reliable: a companion the user can rely on and trust.
- Efficient: the fewest tokens possible, without compromising the first two.

Every setup change states what it does to these three.

## Rules

- Before answering a question about the setup, read the current file or note; never answer from memory.
- Every setup change updates the doc that describes it (note, README line, skill) in the same pass, before the reply to the user.
- Fix an issue you find in the setup (a defect, a failing test, a stale doc) at once, without asking whether to; only a new feature or a redesign goes to the user as a proposal.
- Before proposing or building a new tool, weigh its development and maintenance cost against the problem it solves, and put that question to the user: an agent-facing CLI is stable and cheap, an app the user maintains costs far more.

## Parts

- `authoring/SKILL.md`: before creating, editing, auditing or placing content in any AGENTS.md, CLAUDE.md or skill.
- `strategy.md`: before adding or changing an instruction, skill, tool or extension, and when auditing them: the context budget and how to measure it, where a new skill goes, when a part is promoted, hygiene.
- `subagents/SKILL.md`: before starting a subagent with the `agent` CLI (`agent run`, `ls`, `read`, `msg`, `alarm`): roles, worktrees for workers, the reviewer pair, orchestrator mode.

## pi configuration

- pi reads its config from `~/.pi/agent/`: `AGENTS.md`, `SYSTEM.md`, `extensions/`, `prompts/`, `agents/` (subagent role files) and `settings.json`.
  Skills load from `~/.agents/skills/`, a folder other harnesses read too, plus `~/.pi/agent/skills/` and the paths in the `skills` array of `settings.json`.
  If these folders are symlinked from a dotfiles repo, edit the files in the repo.
- The pi docs (README.md, `docs/`, `examples/`) ship with the package; the pi.dev installer puts it in `~/.pi/agent/install/releases/<version>/node_modules/@earendil-works/pi-coding-agent/`, with the active version in `~/.pi/agent/install/current-version`.
  Read them before touching extensions, skills, themes or settings.
- Extension and skill edits take effect after `/reload`; a headless check is `pi -p --no-session "<prompt>"`.

## Decisions and state in repos

- A durable decision (architecture, method, scope, admin) goes at the bottom of `decision-log.md` at the repo root: `## YYYY-MM-DD - <the decision as a sentence>`, then `Why:`, `Rejected:`, `Source:` (chat or report comment export) and `Status: accepted`.
- Software products with many load-bearing architecture decisions keep one file per decision instead, `docs/decisions/ADR-NNNN-slug.md`.
- The log states the current decisions: a ruling that refines, corrects or overturns an entry patches that entry in place (git keeps the history), and a new entry is only for a question no entry covers; a wholly obsolete entry is deleted and its references redirected.
  Per-file ADRs are the exception: an overturned ADR stays, with `Status: superseded by <ADR id>`.
- Scan the log (`rg '^## ' decision-log.md`) before changing direction, write the entry in the same commit as the change it causes, and name the entry in the reply so the user can veto it.
- An answer that only orders a one-off action gets no entry.
- Handoffs and research notes in `.agents/` are inputs; a decision found there counts once it reaches the log.
- Repos owned by others (a student team, an upstream project) keep their own format.
