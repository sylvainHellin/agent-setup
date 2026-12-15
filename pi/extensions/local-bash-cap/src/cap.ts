/**
 * The cut itself, free of pi imports so tests run it alone: keep about 2 KB
 * from the head and the rest of an 8 KB budget from the tail, at line
 * boundaries when that keeps at least half of each side's budget, else at a
 * UTF-8 character boundary, with one notice line between them.
 */

import { lstatSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";

/** Largest bash result a local model receives, in UTF-8 bytes, notice included. */
export const LOCAL_BASH_MAX_BYTES = 8192;
/** Budget of the head; the tail gets what the head and the notice leave. */
export const LOCAL_BASH_HEAD_BYTES = 2048;

const NL = 0x0a;
const isContinuation = (b: number | undefined) => b !== undefined && (b & 0xc0) === 0x80;

/** "512 B", "6.0 KB", "1.2 MB". */
export function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
	return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Longest path the notice shows, in bytes; a longer one keeps its end behind "…", so the result stays within the cap. */
export const NOTICE_PATH_MAX_BYTES = 512;

function shownPath(path: string): string {
	const buf = Buffer.from(path, "utf8");
	if (buf.length <= NOTICE_PATH_MAX_BYTES) return path;
	let from = buf.length - (NOTICE_PATH_MAX_BYTES - 3);
	while (from < buf.length && isContinuation(buf[from])) from++;
	return `…${buf.subarray(from).toString("utf8")}`;
}

function notice(lines: number | string, size: string, path: string, reason: string): string {
	return `[… ${lines} lines, ${size} cut from the middle (${reason}, ${LOCAL_BASH_MAX_BYTES / 1024} KB cap); full output: ${shownPath(path)}]`;
}

/** Lines in a byte range: newlines, plus one for a last line without one. */
function countLines(buf: Buffer, from: number, to: number): number {
	let n = 0;
	for (let i = from; i < to; i++) if (buf[i] === NL) n++;
	return to > from && buf[to - 1] !== NL ? n + 1 : n;
}

/**
 * The capped text, or undefined when `text` already fits. The notice names
 * how many lines lost some or all of their bytes, how many bytes went, and
 * where the full output is, and `reason` says why the cap applies (default
 * "local model"; the bash mode passes its own).
 */
export function capText(text: string, opts: { fullOutputPath: string; reason?: string }): string | undefined {
	const reason = opts.reason ?? "local model";
	const buf = Buffer.from(text, "utf8");
	if (buf.length <= LOCAL_BASH_MAX_BYTES) return undefined;

	// Head: up to the last newline in the budget, or a character boundary.
	let headEnd = LOCAL_BASH_HEAD_BYTES;
	const lastNl = buf.lastIndexOf(NL, LOCAL_BASH_HEAD_BYTES - 1);
	if (lastNl + 1 >= LOCAL_BASH_HEAD_BYTES / 2) headEnd = lastNl + 1;
	else while (headEnd > 0 && isContinuation(buf[headEnd])) headEnd--;
	const head = buf.subarray(0, headEnd).toString("utf8");
	const headSep = head.endsWith("\n") || head === "" ? "" : "\n";

	// Reserve the widest notice this output can need, then fill the tail.
	const reserved = Buffer.byteLength(notice(countLines(buf, 0, buf.length), "9999.9 KB", opts.fullOutputPath, reason));
	const tailBudget = LOCAL_BASH_MAX_BYTES - headEnd - Buffer.byteLength(headSep) - reserved - 1;
	let tailStart = buf.length - Math.max(tailBudget, 0);
	const firstNl = buf.indexOf(NL, tailStart - 1);
	if (firstNl !== -1 && buf[tailStart - 1] !== NL && firstNl + 1 - tailStart <= tailBudget / 2) tailStart = firstNl + 1;
	else while (tailStart < buf.length && isContinuation(buf[tailStart])) tailStart++;
	tailStart = Math.max(tailStart, headEnd);
	const tail = buf.subarray(tailStart).toString("utf8");

	const headWhole = countLines(buf, 0, headEnd) - (headSep ? 1 : 0);
	const tailWhole = countLines(buf, tailStart, buf.length) - (tailStart > 0 && buf[tailStart - 1] !== NL ? 1 : 0);
	const dropped = countLines(buf, 0, buf.length) - headWhole - tailWhole;
	return `${head}${headSep}${notice(dropped, formatBytes(tailStart - headEnd), opts.fullOutputPath, reason)}\n${tail}`;
}

/** pi's `formatSize`: "512B", "50.0KB", "1.2MB". */
const PI_SIZE = String.raw`\d+(?:\.\d)?(?:B|KB|MB)`;
/**
 * pi's truncation notice (core/tools/bash.js `formatOutput`) as the very end
 * of the text, optionally followed by one of the status lines pi appends
 * (`appendStatus`): a non-zero exit, a timeout, an abort, a missing exit code.
 */
const PI_NOTICE_AT_END = new RegExp(
	String.raw`(?:^|\n\n)\[Showing (?:lines \d+-\d+ of \d+(?: \(${PI_SIZE} limit\))?|last ${PI_SIZE} of line \d+ \(line is ${PI_SIZE}\))\. Full output: ([^\n\]]+)\]` +
		String.raw`(?:\n\nCommand (?:exited with code -?\d+|timed out after \d+(?:\.\d+)? seconds|aborted|terminated without an exit code))?$`,
);
/** The name pi's output files get (utils/output-files.js): `pi-bash-<16 hex>.log`. */
const PI_LOG_NAME = /^pi-bash-[0-9a-f]{16}\.log$/;

/**
 * True when `path` can be a log pi wrote: named as pi names them, directly in
 * the temp dir, an existing regular file owned by this user. A path that a
 * command printed in a look-alike notice fails this unless it names such a file.
 */
export function isPiLogPath(path: string, dir: string = tmpdir()): boolean {
	if (dirname(path) !== dir || !PI_LOG_NAME.test(basename(path))) return false;
	try {
		const st = lstatSync(path);
		return st.isFile() && (typeof process.getuid !== "function" || st.uid === process.getuid());
	} catch {
		return false;
	}
}

/**
 * The full-output log pi already wrote for this result, or undefined.
 * pi's result data come first (`details.fullOutputPath`, then `streamedPath`,
 * the path its last streamed update reported, which survives a timeout or an
 * abort whose thrown error leaves `details` empty); the notice text is read
 * only when both are missing, and only pi's own notice at the end, with a path
 * that passes `isPiLogPath`.
 */
export function fullOutputPathOf(
	details: unknown,
	text: string,
	opts: { streamedPath?: string; tmpDir?: string } = {},
): string | undefined {
	const fromDetails = (details as { fullOutputPath?: unknown } | undefined)?.fullOutputPath;
	if (typeof fromDetails === "string" && fromDetails) return fromDetails;
	if (opts.streamedPath) return opts.streamedPath;
	const fromText = text.match(PI_NOTICE_AT_END)?.[1];
	return fromText && isPiLogPath(fromText, opts.tmpDir) ? fromText : undefined;
}
