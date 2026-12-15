/**
 * Guardrail rules of guardrails.ts: the command patterns, the tmp-rm exemption
 * and one pure classifier. The extension owns the prompt and the logging; this
 * file holds no I/O, so another harness's guardrail plugin can load it as plain
 * TypeScript, and `node --test` covers it (tests/guardrail-rules.test.ts).
 */

// Tier 1, hard block: bare pip/pip3 outside uv context.
// Negative lookbehind excludes "uv pip install" etc.
const BLOCKED_PATTERN = /(?<!uv )pip3?\s+(install|uninstall)\b/i;

// Tier 1, hard block: unrecoverable git working-tree operations.
// These destroy uncommitted/untracked work that git never recorded, so there
// is no reflog or remote to recover from. Never routine for an agent.
const GIT_BLOCKED_PATTERNS: { pattern: RegExp; reason: string }[] = [
	{
		pattern: /git\s+reset\s+--hard(\s|$)/i,
		reason: "git reset --hard blocked: discards uncommitted changes unrecoverably.",
	},
	{
		pattern: /git\s+clean\s+[^;&|]*-[a-z]*f/i,
		reason: "git clean -f blocked: deletes untracked files unrecoverably (use -n to preview).",
	},
	{
		pattern: /git\s+checkout\s+--(\s|$)/i,
		reason: "git checkout -- blocked: discards uncommitted worktree changes unrecoverably.",
	},
];

// Tier 3, plain file deletion: prompt unless every target is under a tmp root.
const DELETION_PATTERNS: RegExp[] = [
	// Recursive / forced file deletion
	/\brm\s+.*-[a-zA-Z-]*r[a-zA-Z-]*f[a-zA-Z-]*(\s|$)/, // rm -rf, rm -fr, rm -r -f, rm --recursive --force
	/\brm\s+.*-[a-zA-Z-]*f[a-zA-Z-]*r[a-zA-Z-]*(\s|$)/, // rm -fr variant
	/\brm\s+--recursive\b/,
	// Recursive without force (rm -r, rm -R, rm -ri), flags within the same command.
	/\brm\s+(?:[^;&|\n]*\s)?-[a-zA-Z]*[rR][a-zA-Z]*(?=\s|$)/,
	/\brm\s+--force\s+--recursive\b/,
	// find recursive deletion: misses the rm patterns above entirely.
	/\bfind\b[^;&|]*-delete\b/i,
	/\bfind\b[^;&|]*-exec\s+rm\b/i,
];

// Tier 3, destructive file/system operations: always prompt.
const DESTRUCTIVE_PATTERNS: RegExp[] = [
	// Wide-open recursive permission changes
	/\bchmod\s+-R\s+(0?777|a+rwx)\b/,
	/\bchown\s+-R\s+\S+\s+\//, // chown -R ... /
	// Disk / block device operations
	/\bdd\s+.*of=\/(dev|disk)\b/,
	/\bmkfs\.\w+\s+\//,
	/\bwipefs\s+-[aA]\s+\//,
	/\bshred\s+/,
	// macOS disk management: any diskutil verb except read-only inspection
	// (list, info, activity, and the apfs list* family such as apfs listUsers).
	/\bdiskutil\s+(?!(list|info|activity)\b|apfs\s+list\w*\b)\S+/i,
	// macOS volume erase/reformat siblings of diskutil/mkfs.
	/\basr\s+(restore|erase)\b/i,
	/\bnewfs_(apfs|hfs)\b/i,
	// `srm` only in command position. A plain \b also matched flag clusters such
	// as `uname -srm`, which blocked harmless commands.
	/(?<![-\w])srm(?=\s|$)/,
	// Time Machine backup deletion: destroys the recovery path.
	/\btmutil\s+delete\b/i,
	// rsync mirror deletion: --delete[-after|-before|-excluded] can wipe a
	// destination tree if the source path is wrong.
	/\brsync\b[^;&|]*--delete/i,
	// Docker persistent-data destruction (named volumes, not throwaway state).
	/\bdocker\s+system\s+prune\b[^;&|]*--volumes\b/i,
	/\bdocker\s+volume\s+rm\b/i,
	/\bdocker(\s+compose|-compose)\s+down\b[^;&|]*(-v\b|--volumes\b)/i,
	// Cloud/remote purge: can empty a remote as fast as a local tree.
	/\brclone\s+(delete|purge|sync)\b/i,
	/\baws\s+s3\s+rm\b[^;&|]*--recursive\b/i,
	/\baws\s+s3\s+rb\b/i,
	// Remote history rewrite (--force also matches --force-with-lease).
	/\bgit\s+push\b[^;&|]*(--force|-f)\b/i,
	// Worktrunk removal that discards uncommitted work (-f, --force) or deletes an
	// unmerged branch (-D, --force-delete); a plain `wt remove` refuses both.
	/\bwt\s+remove\b[^;&|]*(\s-[a-zA-Z]*[fD]|--force)/,
	// crontab -r wipes the entire crontab, one key away from crontab -e.
	/\bcrontab\s+-[a-z]*r[a-z]*\b/i,
];

// Narrow exemption for Tier 3: an `rm` (including rm -rf) whose targets ALL
// resolve strictly UNDER a throwaway tmp root passes without the destructive
// prompt. Deliberately conservative: on any doubt (relative paths, variables
// other than $TMPDIR, globs, `..` traversal, quoting/escaping, or command
// chaining/redirection) it returns false and the normal gate applies.
export function isExemptTmpRm(command: string): boolean {
	const cmd = command.trim();
	// Single, unchained rm only: reject anything that could chain, pipe,
	// redirect, substitute, or expand beyond a plain rm invocation.
	if (/[;&|`\n]|\$\(|<|>/.test(cmd)) return false;
	if (!/^rm\b/.test(cmd)) return false;

	// Allowed throwaway roots. $TMPDIR is honoured only when set to an
	// absolute path; no other variable is trusted.
	const roots = ["/tmp", "/var/tmp"];
	const tmpdir = process.env.TMPDIR;
	if (tmpdir && tmpdir.startsWith("/")) roots.push(tmpdir.replace(/\/+$/, ""));

	// Everything after `rm` that is not a flag is a delete target.
	const targets = cmd
		.split(/\s+/)
		.slice(1)
		.filter((t) => t !== "" && !t.startsWith("-"));
	if (targets.length === 0) return false; // nothing concrete to delete -> gate it

	for (const raw of targets) {
		// Reject any char we will not resolve: variables, globs, brace/home
		// expansion, quotes, backslash escapes.
		if (/[$*?\[\]{}~'"\\]/.test(raw)) return false;
		if (!raw.startsWith("/")) return false; // must be absolute
		const path = raw.replace(/\/+$/, "") || "/";
		if (path.split("/").some((seg) => seg === "..")) return false; // no traversal
		// Must sit strictly UNDER a root, never equal the root itself.
		const under = roots.some((root) => path !== root && (path + "/").startsWith(root + "/"));
		if (!under) return false;
	}
	return true;
}

// Commands that match Tier 2 or Tier 3 patterns but are safe to allow.
// Global installs (pnpm/npm -g) are deliberately not listed, so adopting a
// global tool always prompts for approval (Tier 2).
const WHITELIST_PATTERNS: RegExp[] = [/\bcargo\s+install\s+--path\s+\.\s*/];

// Machine-global installs: blocked outright in unattended (no-UI) runs.
// Project-local installs stay allowed unattended.
const GLOBAL_INSTALL_PATTERNS: RegExp[] = [
	/\bpnpm\s+(add|install)\b[^;&|]*(\s-g\b|--global\b)/i,
	/\bnpm\s+(install|i)\b[^;&|]*(\s-g\b|--global\b)/i,
	/\byarn\s+global\s+add\b/i,
	/\bbun\s+(add|install)\b[^;&|]*(\s-g\b|--global\b)/i,
	/\buv\s+tool\s+install\b/i,
	/\bbrew\s+(install|uninstall|upgrade)\b/i,
	/\bcargo\s+install\b/i,
	/\bapt(-get)?\s+(install|remove|purge)\b/i,
	/\bgem\s+install\b/i,
	/\bgo\s+install\b/i,
];

// Tier 2, prompt for confirmation: all other package managers.
const PROMPT_PATTERNS: RegExp[] = [
	/\bnpm\s+(install|ci|link|uninstall|update)\b/i,
	/\bpnpm\s+(add|install|remove)\b/i,
	/\byarn\s+(add|remove|install)\b/i,
	/\bbun\s+(add|install|remove)\b/i,
	/\buv\s+(add|pip\s+install|pip\s+uninstall)\b/i,
	/\bbrew\s+(install|uninstall|upgrade)\b/i,
	/\bcargo\s+install\b/i,
	/\bapt(-get)?\s+(install|remove|purge)\b/i,
	/\bgem\s+install\b/i,
	/\bgo\s+install\b/i,
];

// ---------------------------------------------------------------------------
// File writes from a heredoc: the body is data the writer stores, not shell.
// ---------------------------------------------------------------------------

// Plain words, or a quoted path, with no character that could expand, chain,
// redirect, group or comment.
const ARG = String.raw`(?:[^\s'"$\x60\\#;&|<>(){}]+|'[^'$\x60\\#;&|<>(){}]*'|"[^"$\x60\\#;&|<>(){}]*")`;
// The one literal directory a `cd` prefix may take: ARG minus glob characters
// (`* ? [ ]`, also quoted), `!` and a leading `-` (an option or `cd -`); `~`
// only as `~` or `~/path`, never `~user`.
const CD_CHAR = String.raw`[^\s'"$\x60\\#;&|<>(){}*?\[\]!~]`;
const CD_QUOTED = String.raw`[^$\x60\\#;&|<>(){}*?\[\]!`;
const CD_DIR =
	String.raw`(?:~(?:/${CD_CHAR}*)?|(?!-)${CD_CHAR}+|'(?!-)${CD_QUOTED}']+'|"(?!-)${CD_QUOTED}"]+")`;
// `edt` and `wr` may follow one plain `cd <CD_DIR> &&`; `cat` and `tee` may not.
const WRITE_OPENER = new RegExp(
	String.raw`^(?:(?:cd[ \t]+${CD_DIR}[ \t]*&&[ \t]*)?(?:edt|wr)(?:[ \t]+${ARG})+|cat[ \t]*>>?[ \t]*${ARG}|tee(?:[ \t]+-a)?[ \t]+${ARG})` +
		String.raw`[ \t]*<<(['"])([A-Za-z0-9_]+)\1$`,
);

/**
 * The opening line when the whole command is one file write fed by a quoted
 * heredoc whose closing line ends the command, otherwise undefined. The write
 * is `edt`, `wr` (either may follow `cd <dir> &&`), `cat >`, `cat >>` or `tee`.
 * Strict on purpose: reading heredocs line by line inside arbitrary shell
 * (continuations, comments, quotes across lines, pipes, unquoted bodies) let
 * executed text pass as data, so any other shape is classified whole.
 */
export function heredocWriteOpener(command: string): string | undefined {
	const [opener, ...rest] = command.split("\n");
	const word = WRITE_OPENER.exec(opener)?.[2];
	const end = word === undefined ? -1 : rest.indexOf(word);
	if (end === -1 || rest.slice(end + 1).some((line) => line.trim() !== "")) return undefined;
	return opener;
}

export type CommandVerdict =
	| { kind: "allow" }
	| { kind: "block"; reason: string }
	// global: installs beyond the project (blocked when nobody can answer).
	| { kind: "package"; global: boolean }
	| { kind: "destructive" };

/**
 * Classify one shell command, its leading `# explanation` already cut.
 * `package` and `destructive` mean: ask the user.
 */
export function classifyCommand(fullCommand: string): CommandVerdict {
	// Text a file writer stores is not run; everything else is still matched.
	const command = heredocWriteOpener(fullCommand) ?? fullCommand;
	if (BLOCKED_PATTERN.test(command)) {
		return { kind: "block", reason: "Bare pip/pip3 install blocked. Use uv instead." };
	}
	for (const { pattern, reason } of GIT_BLOCKED_PATTERNS) {
		if (pattern.test(command)) return { kind: "block", reason };
	}
	// `git restore` is blocked unless it targets the index (--staged).
	if (/git\s+restore(\s|$)/i.test(command) && !/git\s+restore\s+.*--staged/i.test(command)) {
		return {
			kind: "block",
			reason: "git restore blocked: discards uncommitted worktree changes unrecoverably (use --staged to unstage).",
		};
	}

	if (WHITELIST_PATTERNS.some((p) => p.test(command))) return { kind: "allow" };

	if (PROMPT_PATTERNS.some((p) => p.test(command))) {
		return { kind: "package", global: GLOBAL_INSTALL_PATTERNS.some((p) => p.test(command)) };
	}

	const otherDestructive = DESTRUCTIVE_PATTERNS.some((p) => p.test(command));
	const isDeletion = DELETION_PATTERNS.some((p) => p.test(command));
	if (otherDestructive || isDeletion) {
		if (isExemptTmpRm(command)) return { kind: "allow" };
		return { kind: "destructive" };
	}

	return { kind: "allow" };
}
