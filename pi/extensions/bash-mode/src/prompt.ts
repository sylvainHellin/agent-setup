/**
 * The bash mode's part of the system prompt: SYSTEM.md's bullets about the read, edit, codemode and python tools
 * give way to the CLIs that stand in for them. Free of pi imports so the tests run it alone.
 */

export const BASH_MODE_BLOCK = `\
- Tools: \`bash\` and \`read\`; edits, Python, web, documents, terminals and subagents are CLIs run through bash. Read text with \`cat\`, \`sed -n\` or \`rg\`; \`read\` is for images, PDFs, skills and long files in pages.
- \`edt <path>\` takes exact replacements on stdin as blocks: \`<<<<<<< SEARCH\`, old text, \`=======\`, new text, \`>>>>>>> REPLACE\`; each old text matches once in the original file, several blocks are allowed, and it prints the diff. When the old or new text holds a \`=======\` line, tag all three markers of that block (\`<<<<<<< SEARCH x7\`, \`======= x7\`, \`>>>>>>> REPLACE x7\`); edt refuses a block with more than one separator.
- \`wr <path>\` writes stdin to a new file, parent folders included; an existing file changes through \`edt\`. Feed both a quoted heredoc (\`<<'EOF'\`) so quotes, \`$\` and backslashes stay literal.
- \`py '<code>'\` (or a quoted heredoc) runs Python in a kernel kept per session, so variables and loaded data survive between calls; \`pl\`, \`pd\`, \`np\`, \`duckdb\` are preloaded, figures are saved as PNG files whose paths it prints, and \`--timeout S\` (default 120) interrupts a cell without losing state. Use it instead of \`python3 - <<\`, \`python -c\` or a throwaway \`.py\` script.
  Bash keeps \`uv run --with\` scripts for libraries outside py's set, \`uv run python -c\` importing the repo's own package, and one-line \`| python -c\` filters on a command's output.
- Search with \`rg\` and \`fd\`. Web: \`web search "<query>"\`, \`web fetch <url>\`, \`web answer "<question>"\`. Documents: \`doc parse <file>\` turns PDFs, Office files and scans into Markdown.
- A command still running at its \`timeout\` (default 120 s) moves to the background: the result gives its pid and log, and a message with its exit code arrives when it ends. Do other work or end the turn meanwhile; never poll it with \`sleep\` or a loop.
- Programs that must stay alive (dev servers, watchers, interactive agents) run as blocks of the Rex session \`agents\` (\`rex new agents\` when \`rex ls\` lacks it): \`rex run -s agents --focus=false --keep-open --label <project>-<job> -c <dir> -- <command>\`, read with \`rex capture -s agents -b <label> --trim\`, waited on with \`rex wait -s agents <label> --for 10m\` and closed with \`rex block close -s agents <label>\` when done.
- Subagents are separate pi processes: \`agent run <role> "<task>"\` (worker, reviewer, scout, researcher) prints its name and report path, and its exit wakes this session. \`agent msg <session> "<text>"\`, \`agent alarm <duration>\`, \`agent ls\`, \`agent sessions\` and \`agent read <id>\` cover the rest (\`agent --help\`).
- Run at most three workers or reviewers that build, run test suites or drive a browser at the same time; scout and researcher do not count.`;

/** SYSTEM.md lines the block replaces, by their start. */
const REPLACED = [
	"- Use bash for file operations",
	"- `codemode` runs",
	"- Use the `python` tool",
	"  Bash keeps `uv run --with`",
];

/** The system prompt with SYSTEM.md's tool bullets swapped for the block, or the block put first when none is found. */
export function bashModePrompt(systemPrompt: string): string {
	const lines = systemPrompt.split("\n");
	const at = lines.findIndex((l) => REPLACED.some((p) => l.startsWith(p)));
	if (at === -1) return `${BASH_MODE_BLOCK}\n\n${systemPrompt}`;
	const kept = lines.filter((l, i) => i < at || !REPLACED.some((p) => l.startsWith(p)));
	kept.splice(at, 0, BASH_MODE_BLOCK);
	return kept.join("\n");
}
