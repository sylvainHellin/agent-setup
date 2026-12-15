# AI assistant blueprint

The harness used is [pi](https://github.com/earendil-works/pi), a minimal, extensible terminal coding agent, applied daily to coding tasks, as well as scientific and administrative work.
The skills and instruction files are plain Markdown and transfer to other harnesses, but the extensions are pi-specific.

It is meant as an inspiration to adapt and customize, rather than a setup to copy exactly as it is.

## What is inside

| Path | What it is |
|---|---|
| [`pi/extensions/`](pi/extensions/README.md) | 29 pi extensions: context management without lossy summaries (`prune` with an automatic mode, `smart-compact`), a plan and annotate review loop, a comment inbox for tidemark, `/review` and `/diff` with inline comments, an orchestrator mode, a persistent Python tool, guardrails. |
| [`pi/skills/`](pi/skills/README.md) | Seven generic skills: agents (writing skills and instruction files, subagents), code and code review (tests first, parallel worktrees), writing (avoiding AI tells), documents (Typst and LaTeX, TikZ figures, document parsing), knowledge (Obsidian vault and Zotero), web, task tracking. |
| [`pi/AGENTS.md`](pi/AGENTS.md), [`pi/SYSTEM.md`](pi/SYSTEM.md) | Global instructions and a persona template, with placeholders for personal details. |
| [`pi/agents/`](pi/agents/) | Role files for the subagents the `agent` command starts as separate pi processes: scout, researcher, worker, reviewer. |
| [`pi/prompts/`](pi/prompts/) | Prompt templates: plan, brainstorm, debug, grill-me, research, handoffs, wrap-up, commit. |
| [`TOOLS.md`](TOOLS.md) | The CLIs and apps the setup relies on. |

HTML report pages and lessons come from [Tidemark](https://github.com/sylvainHellin/tidemark): the agent writes a long answer or a lesson as a page, the reader comments inline in the browser and pastes the exported comments back into the chat.
That repo holds the page template with its themes (plain, TUM), the `tidemark` CLI, and the `tidemark` and `tutor` skills.

For TikZ figures in one consistent look, see [tex-fig](https://github.com/sylvainHellin/tex-fig); the `documents` skill teaches the agent to use it.

## Install

pi itself comes from its installer, `curl -fsSL https://pi.dev/install.sh | sh`, on macOS and Linux alike.

```sh
git clone https://github.com/sylvainHellin/agent-setup.git ~/code/agent-setup
cd ~/code/agent-setup
```

pi reads its global config from `~/.pi/agent/`.
The parts to use are linked or copied there:

```sh
ln -s ~/code/agent-setup/pi/extensions ~/.pi/agent/extensions
ln -s ~/code/agent-setup/pi/skills     ~/.pi/agent/skills
ln -s ~/code/agent-setup/pi/agents     ~/.pi/agent/agents
ln -s ~/code/agent-setup/pi/prompts    ~/.pi/agent/prompts
cp pi/AGENTS.md pi/keybindings.json ~/.pi/agent/
cp pi/SYSTEM.md ~/.pi/agent/APPEND_SYSTEM.md
mkdir -p ~/.local/bin && ln -s ~/.pi/agent/extensions/session-channel/bin/agent ~/.local/bin/agent
for f in edt wr py; do ln -s ~/.pi/agent/extensions/bash-mode/bin/$f ~/.local/bin/$f; done
```

`APPEND_SYSTEM.md` adds the persona to pi's default system prompt; saved as `SYSTEM.md`, it replaces that prompt instead.
The placeholders in `AGENTS.md` and `APPEND_SYSTEM.md` need filling in, and [`pi/settings.example.json`](pi/settings.example.json) merges into `~/.pi/agent/settings.json`; pi picks everything up after a restart.
The last two lines put the `agent` command and the bash mode's `edt`, `wr` and `py` on the PATH (`~/.local/bin` must be on it, and Node 22.18 or later installed).
`agent` starts each subagent as a separate pi process in a background Rex tab and wakes the calling session when the child ends (`agent --help`).
The third-party CLIs and apps the skills call, Rex among them, are listed in [`TOOLS.md`](TOOLS.md), with install steps for macOS and Linux.

For report pages and lessons, Tidemark installs as its README describes (sections Install, Configure and Agent skills).
The `skills` entry in `settings.example.json` already points pi at its skills in `~/code/tidemark/skills`.

## License

MIT, see [`LICENSE`](LICENSE).
Vendored code keeps its own license: `pi/extensions/smart-compact/` (MIT, fork of dasomji/pi-smart-compact) and `pi/extensions/worktrunk.ts` (MIT or Apache-2.0, fork of the pi plugin that max-sixty/worktrunk installs).
