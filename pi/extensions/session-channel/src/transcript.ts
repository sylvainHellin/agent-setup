/**
 * The last turns of a session file, condensed for another agent: user, assistant and peer text and one line
 * per tool call; no thinking, no tool output, no system or compaction entries.
 * Only the active branch counts: the chain of parents from the last entry in the file.
 */

import { CUSTOM_TYPE } from "./message.ts";

export const DEFAULT_TURNS = 3;
export const MAX_TURNS = 10;
const TEXT_CHARS = 1500;
const CALL_CHARS = 120;
export const MAX_CHARS = 16_000;

const ARG_KEYS = ["command", "path", "file_path", "pattern", "query", "action", "url", "description", "prompt", "code"];

interface Line {
	role: "user" | "assistant" | "peer";
	text: string;
	at?: string;
}

function clip(text: string, max: number): string {
	const t = text.trim();
	if (t.length <= max) return t;
	const head = Math.floor(max * 0.6);
	return `${t.slice(0, head)} […] ${t.slice(t.length - (max - head))}`;
}

function oneLine(text: string, max: number): string {
	const t = text.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b: any) => b?.type === "text" && typeof b.text === "string")
		.map((b: any) => b.text)
		.join("\n");
}

export function compactCall(name: string, args: unknown): string {
	let shown = "";
	if (args && typeof args === "object") {
		const a = args as Record<string, unknown>;
		const key = ARG_KEYS.find((k) => typeof a[k] === "string" && (a[k] as string).trim());
		shown = key ? String(a[key]) : JSON.stringify(a);
		if (key && name === "sessions" && typeof a.id === "string") shown = `${shown} ${a.id}`;
	}
	return oneLine(shown ? `${name}: ${shown}` : name, CALL_CHARS);
}

/** Entries of the active branch, in order. */
function activeBranch(jsonl: string): any[] {
	const byId = new Map<string, any>();
	let last: any;
	for (const raw of jsonl.split("\n")) {
		if (!raw.trim()) continue;
		let e: any;
		try {
			e = JSON.parse(raw);
		} catch {
			continue; // a line being written
		}
		if (!e || typeof e.id !== "string" || e.type === "session") continue;
		byId.set(e.id, e);
		last = e;
	}
	const path: any[] = [];
	const seen = new Set<string>();
	for (let e = last; e && !seen.has(e.id); e = e.parentId ? byId.get(e.parentId) : undefined) {
		seen.add(e.id);
		path.push(e);
	}
	return path.reverse();
}

function linesOf(entry: any): Line[] {
	if (entry.type === "custom_message" && entry.customType === CUSTOM_TYPE) {
		const from = entry.details?.from?.shortId ?? "?";
		return [{ role: "peer", text: `[from session ${from}] ${entry.details?.body ?? textOf(entry.content)}`, at: entry.timestamp }];
	}
	if (entry.type !== "message") return [];
	const m = entry.message;
	if (m?.role === "user") {
		const text = textOf(m.content);
		return text.trim() ? [{ role: "user", text: clip(text, TEXT_CHARS), at: entry.timestamp }] : [];
	}
	if (m?.role !== "assistant" || !Array.isArray(m.content)) return [];
	const out: Line[] = [];
	for (const b of m.content) {
		if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ role: "assistant", text: clip(b.text, TEXT_CHARS) });
		else if (b?.type === "toolCall") out.push({ role: "assistant", text: `  > ${compactCall(String(b.name), b.arguments)}` });
	}
	return out;
}

function stamp(iso: string | undefined): string {
	if (!iso) return "";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "";
	const p = (n: number) => String(n).padStart(2, "0");
	return ` ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function render(turn: Line[]): string {
	const out = [`--- turn${stamp(turn[0]?.at)} ---`];
	let prev = "";
	for (const l of turn) {
		if (l.text.startsWith("  > ")) out.push(l.text);
		else out.push(l.role === prev ? l.text : `${l.role}: ${l.text}`);
		prev = l.text.startsWith("  > ") ? prev : l.role;
	}
	return out.join("\n");
}

/**
 * The last `turns` turns of a session file's text, oldest first; a turn opens at a user or peer message.
 * Older turns are dropped first to stay within MAX_CHARS.
 */
export function condense(jsonl: string, turns = DEFAULT_TURNS, maxChars = MAX_CHARS): string {
	const n = Math.min(Math.max(Math.floor(turns) || DEFAULT_TURNS, 1), MAX_TURNS);
	const groups: Line[][] = [];
	for (const entry of activeBranch(jsonl)) {
		for (const line of linesOf(entry)) {
			if (line.role !== "assistant" || !groups.length) groups.push([]);
			groups[groups.length - 1].push(line);
		}
	}
	const picked = groups.slice(-n).map(render);
	while (picked.length > 1 && picked.join("\n\n").length > maxChars) picked.shift();
	let out = picked.join("\n\n");
	if (out.length > maxChars) out = clip(out, maxChars);
	return out || "(no turns yet)";
}

const RESULT_CHARS = 200;

/**
 * One session-file line as `agent watch` prints it while following: the same text and one line per tool call
 * as `condense`, plus each tool result cut to one short line; an unfinished or foreign line gives nothing.
 */
export function followLines(raw: string): string[] {
	let e: any;
	try {
		e = JSON.parse(raw);
	} catch {
		return [];
	}
	if (e?.type === "message" && e.message?.role === "toolResult") {
		const text = textOf(e.message.content);
		const shown = text.trim() ? oneLine(text, RESULT_CHARS) : "(no output)";
		return [`    ${e.message.isError ? "! " : ""}${shown}`];
	}
	return linesOf(e ?? {}).map((l) => (l.text.startsWith("  > ") ? l.text : `${l.role}: ${l.text}`));
}
