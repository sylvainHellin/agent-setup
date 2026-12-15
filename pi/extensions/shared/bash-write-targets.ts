/**
 * The files a bash command would overwrite through the bash mode's write paths: the path after `wr`, and the
 * target of a plain `>` redirection (`>`, `N>`, `&>`, `>|`). Appends (`>>`), fd duplications (`2>&1`, `>&2`) and
 * process substitution are not writes over a file and are left out, and so is text the shell does not parse as
 * redirections: heredoc bodies, quoted strings, `[[ ]]` tests and `(( ))` arithmetic.
 *
 * A heuristic, free of pi imports: it reads the command text, it does not run a shell parser. Writes through other
 * programs (`cp`, `mv`, `tee`, `sed -i`, a Python script) are not seen, and a relative target is reported as
 * written, so the caller resolves it against the session cwd even after a `cd` in the same command.
 */

const QUOTE_MARK = "\u0000";

/** The command with every heredoc body removed, the `<<WORD` operator line kept. */
function stripHeredocs(command: string): string {
	const out: string[] = [];
	const pending: { word: string; dash: boolean }[] = [];
	for (const line of command.split("\n")) {
		if (pending.length) {
			const { word, dash } = pending[0];
			if ((dash ? line.replace(/^\t+/, "") : line) === word) pending.shift();
			continue;
		}
		out.push(line);
		for (const m of line.matchAll(/<<(-?)[ \t]*(['"]?)([A-Za-z_][\w-]*)\2/g)) pending.push({ word: m[3], dash: m[1] === "-" });
	}
	return out.join("\n");
}

/** Quoted strings replaced by numbered markers, so their text cannot look like an operator. */
function maskQuotes(command: string): { masked: string; quoted: string[] } {
	const quoted: string[] = [];
	const masked = command.replace(/'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, (q) => {
		quoted.push(q.slice(1, -1));
		return `${QUOTE_MARK}${quoted.length - 1}${QUOTE_MARK}`;
	});
	return { masked, quoted };
}

const unmask = (token: string, quoted: string[]) =>
	token.replace(new RegExp(`${QUOTE_MARK}(\\d+)${QUOTE_MARK}`, "g"), (_m, i) => quoted[Number(i)] ?? "");

const REDIRECT = /(^|[^<>&=\-])(?:\d*|&)>(?![>&(])\|?[ \t]*([^\s;&|()<>]+)/g;

export function bashWriteTargets(command: string): string[] {
	const { masked, quoted } = maskQuotes(stripHeredocs(command));
	const parsed = masked.replace(/\[\[[^\]]*\]\]/g, " ").replace(/\(\([^)]*\)\)/g, " ");
	const targets: string[] = [];
	for (const m of parsed.matchAll(REDIRECT)) targets.push(unmask(m[2], quoted));
	for (const segment of parsed.split(/&&|\|\||[;|&\n]/)) {
		const words = segment.trim().split(/\s+/).filter(Boolean);
		while (words.length && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
		if (!words.length || !/(^|\/)wr$/.test(words[0])) continue;
		const path = words.slice(1).find((w) => !w.startsWith("-") && !w.startsWith("<"));
		if (path) targets.push(unmask(path, quoted));
	}
	return targets;
}
