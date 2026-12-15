/**
 * Pure helpers for the compact tool rows: what a call's one line says and how its result is summed up.
 * Kept free of pi imports so `node --test` runs them without the pi runtime.
 */

/** Lines of output a running or failed call keeps under its row. */
export const TAIL_LINES = 4;

export interface Headline {
	/** The one line that names the call. */
	text: string;
	/** Lines of the call left out after it. */
	more: number;
}

function homeAsTilde(path: string, home: string): string {
	if (!home) return path;
	if (path === home) return "~";
	return path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

/** A text's first non-blank line and how many non-blank lines follow it. */
function firstLine(text: string): Headline {
	const lines = text.split("\n").filter(line => line.trim() !== "");
	return { text: (lines[0] ?? "").trim(), more: Math.max(0, lines.length - 1) };
}

/** The line that names a call: a command's first line, a path with its line range, else the first text argument. */
export function headline(toolName: string, args: unknown, home: string): Headline {
	const a = (args ?? {}) as Record<string, unknown>;
	if (toolName === "read") {
		const path = typeof a.path === "string" ? homeAsTilde(a.path, home) : "";
		const offset = typeof a.offset === "number" ? a.offset : undefined;
		const limit = typeof a.limit === "number" ? a.limit : undefined;
		if (!path || (offset === undefined && limit === undefined)) return { text: path, more: 0 };
		const from = offset ?? 1;
		return { text: `${path}:${from}${limit === undefined ? "" : `-${from + limit - 1}`}`, more: 0 };
	}
	if (toolName === "bash") return firstLine(typeof a.command === "string" ? a.command : "");
	const text = Object.values(a).find(value => typeof value === "string");
	if (typeof text === "string") return firstLine(text);
	return { text: Object.keys(a).length === 0 ? "" : JSON.stringify(a), more: 0 };
}

/** `12 lines · 3.4s`: the size of the output, and the duration once it is worth reading. */
export function summary(output: string, durationMs: number | undefined): string {
	const count = output.split("\n").filter(line => line.trim() !== "").length;
	const size = count === 0 ? "no output" : `${count} line${count === 1 ? "" : "s"}`;
	if (durationMs === undefined || durationMs < 1000) return size;
	const seconds = durationMs / 1000;
	return `${size} · ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

/** The last non-blank lines of an output. */
export function tail(output: string, count: number): string[] {
	return output
		.split("\n")
		.filter(line => line.trim() !== "")
		.slice(-count);
}

/**
 * Whether the renderers are being resolved for `/export`. The HTML export asks for them through the same hook as the
 * transcript and gives no sign of it, so the call stack is the only tell, and pi runs from a bundle, so the stack
 * names the exporter's functions and not its files. A pi release that renames them makes this answer false, and the
 * export then shows the compact rows.
 */
export function fromHtmlExport(stack?: string): boolean {
	return /\bat (?:\w+\.)?(?:exportSessionToHtml|exportToHtml|preRenderCustomTools) /.test(stack ?? deepStack());
}

/** The current call stack, deep enough to reach the exporter through a chain of renderer resolvers. */
function deepStack(): string {
	const limit = Error.stackTraceLimit;
	Error.stackTraceLimit = 30;
	try {
		return new Error().stack ?? "";
	} finally {
		Error.stackTraceLimit = limit;
	}
}
