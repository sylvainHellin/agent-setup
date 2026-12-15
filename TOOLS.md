# Tools

The CLIs and apps behind this setup, grouped by origin.
The skills in `pi/skills/` name the ones they call.

## Own tools

| Tool | Command | What it does |
|---|---|---|
| [web-cli](https://github.com/sylvainHellin/web-cli) | `web` | LLM-friendly web access in one Rust binary: search, fetch, sourced answers and crawls over managed APIs, with provider fallback (`web` skill). |
| [doc-cli](https://github.com/sylvainHellin/doc-cli) | `doc` | Turns documents into Markdown: Office files and born-digital PDFs parsed locally, scans routed to local or cloud OCR (`documents` skill). |
| [zot](https://github.com/sylvainHellin/zot) | `zot` | Queries and maintains a Zotero library: hybrid semantic search, fulltext, BibTeX export, and adding or editing items (`knowledge` skill). |
| [plane-cli](https://github.com/sylvainHellin/plane-cli) | `plane` | Reads and writes issues on a self-hosted Plane instance without `curl` and `jq` pipelines (`productivity` skill). |
| [mailypoppins](https://github.com/sylvainHellin/mailypoppins) | `mp` | Mail client with a CLI, a terminal UI and a macOS app, where every draft is a Markdown file the user and the agent edit together. |
| [tts-cli](https://github.com/sylvainHellin/tts-cli) | `tts` | Text to speech: a thin wrapper around the MiniMax API, with optional local CPU backends (Kokoro, StyleTTS2, Chatterbox). |
| [textfold](https://github.com/sylvainHellin/textfold) | `textfold` | Fork of TextFold (chenxiachan/textfold), which folds any text from a one-screen map down to every word. |
| [Tidemark](https://github.com/sylvainHellin/tidemark) | `tidemark` | HTML report pages and lessons the reader comments on in the browser: the page template, the CLI, a server with a library app, and the `tidemark` and `tutor` skills. |
| [tex-fig](https://github.com/sylvainHellin/tex-fig) | | LaTeX/TikZ package that gives every figure in papers and slides one consistent look (`documents` skill). |
| [helix-anywhere](https://github.com/sylvainHellin/helix-anywhere) | | Edit the selected text of any macOS application in the Helix editor and paste it back. |

Not public yet:

- typst2pptx: compiles a Typst deck into a PDF and a PowerPoint file with per-slide speaker notes.

## Harness and terminal

| Tool | What it is for |
|---|---|
| [pi](https://github.com/earendil-works/pi) | The coding agent harness everything here plugs into: extensions, skills, prompts, subagent definitions. |
| [pi-vim](https://github.com/lajarre/pi-vim) | pi package that gives the prompt editor a vim mode. |
| [Rex](https://www.superlogical.com/rex/) | Terminal app (macOS and iOS clients, a server for Linux, FreeBSD and Windows) with a CLI: the `agent` command opens each subagent in a background Rex tab, and long-running jobs run as blocks of the Rex session `agents`, which outlive the call that started them. |
| [Neovim](https://neovim.io) | Editor for code, notes, drafts and plan review. |
| [Ghostty](https://ghostty.org) | Terminal emulator. |

## Third-party CLIs the skills rely on

| Tool | What it is for in this setup |
|---|---|
| ripgrep (`rg`) | Content search in code and in the notes vault; the default over `grep`. |
| fd | Filename search; the default over `find`. |
| uv | Runs every Python script, tool and dependency (`code` skill). |
| pnpm | Every JavaScript and TypeScript install (`code` skill). |
| gh | GitHub CLI for repos, issues and pull requests. |
| jq | Filters the `--json` output of the CLIs above. |
| typst | Typst documents and slide decks (`documents` skill). |
| tectonic | Self-contained LaTeX engine for `.tex` documents and tex-fig renders (`documents` skill). |
| pandoc | Converts between document formats (Markdown, LaTeX, Word); not called by the skills. |
| poppler | `pdftoppm` renders PDF pages to PNG for visual checks, `pdftotext` extracts paper text. |
| ImageMagick | Contact sheets and image trimming for slide checks. |
| ffmpeg | Frames and contact sheets from videos (`web` skill, YouTube). |
| yt-dlp | YouTube transcripts and video downloads (`web` skill). |
| Rust (`rustup`) | Builds the Rust CLIs above with `cargo install --path .`. |
| stow | Symlinks a dotfiles repo into place; useful when this config lives in one. |
| [Worktrunk](https://worktrunk.dev) (`wt`) | Git worktrees for parallel agent work: one branch per worktree, created, listed and merged back with one command each (`code` skill). |
| lazygit | Terminal UI for git. |
| yazi | Terminal file manager. |
| zoxide | Jumps to frequently used directories. |
| [qmd](https://github.com/tobi/qmd) | Local hybrid (keyword and semantic) search over Markdown notes; the `knowledge` skill escalates to it when `rg` finds nothing. |
| [crawl4ai](https://github.com/unclecode/crawl4ai) | Local crawler (`crwl`) that turns pages into Markdown without API keys; not called by the skills. |
| [BrowserOS](https://github.com/browseros-ai/BrowserOS) | Agent-driven browser for clicks, forms and sign-ins (`web` skill); sessions share it, so each closes the tabs it opened. |
| [Superwhisper](https://superwhisper.com) | Dictation and transcription on macOS. |
| [Obsidian](https://obsidian.md) | The notes vault the `knowledge` skill reads and writes. |
| [Zotero](https://www.zotero.org) with [Better BibTeX](https://retorque.re/zotero-better-bibtex/) | Reference library and citation keys, reached through `zot`. |
| [Plane](https://plane.so) | Self-hosted task tracker behind the `productivity` skill; runs in Docker on any server. |

## Install

pi comes from its own installer on macOS and Linux alike:

```sh
curl -fsSL https://pi.dev/install.sh | sh
pi install npm:pi-vim
```

On macOS, the command-line tools and apps come from Homebrew:

```sh
brew install node ripgrep fd uv pnpm gh jq typst tectonic pandoc poppler imagemagick ffmpeg stow worktrunk lazygit yazi zoxide neovim rustup
brew install --cask ghostty obsidian zotero browseros superwhisper
```

On Linux, the same command-line tools come from the distribution's package manager (`ripgrep`, `fd-find`, `gh`, `jq`, `pandoc`, `poppler-utils`, `imagemagick`, `ffmpeg`, `stow`, `neovim`) and the rest from their own installers (Node, uv, pnpm, rustup, typst, tectonic, worktrunk, lazygit, yazi, zoxide).
The `agent` CLI and the bash mode's helpers need Node 22.18 or later on the PATH, newer than most distributions ship, and the pi.dev installer keeps its own Node off the PATH; [nodejs.org](https://nodejs.org/en/download) lists the installers.
Debian and Ubuntu install `fd` as `fdfind`, so link it under the name the skills call: `ln -s "$(command -v fdfind)" ~/.local/bin/fd`.

On both, once uv, pnpm and worktrunk are there:

```sh
wt config shell install
uv tool install --upgrade "yt-dlp[default,curl-cffi]" --with bgutil-ytdlp-pot-provider
uv tool install crawl4ai && crawl4ai-setup
pnpm add -g @tobilu/qmd
```

Rex installs as https://www.superlogical.com/rex/docs/installation describes: the app on macOS, the server on Linux.
On macOS, link the app's `rex` CLI into a folder on the PATH such as `~/.local/bin`, since the app puts it there only inside a Rex pane.
Better BibTeX installs from its release page into Zotero.
Plane self-hosting follows https://developers.plane.so/self-hosting/overview.
The tools in "Own tools" install from their repos as each README describes.
