/**
 * The text the `sessions` tool and `agent sessions` / `agent read` show for this machine's sessions.
 */

import type { Listed, ReadResult } from "./ops.ts";

export function ago(iso: string, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
	if (s < 60) return `${s}s ago`;
	if (s < 3600) return `${Math.round(s / 60)}m ago`;
	if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
	return `${Math.round(s / 86_400)}d ago`;
}

/** One line per live session: short id, state, last activity, cwd, title. */
export function formatList(sessions: Listed[], now = Date.now()): string {
	if (!sessions.length) return "No other live pi sessions on this machine.";
	return sessions
		.map(
			(r) =>
				`${r.shortId}  ${r.state}  ${ago(r.lastActivity, now)}  ${r.cwd}  "${r.title || "untitled"}"${r.terminal ? `  (terminal ${r.terminal}, not a session id)` : ""}`,
		)
		.join("\n");
}

export function formatRead(r: Extract<ReadResult, { ok: true }>, now = Date.now()): string {
	const head = `Session ${r.shortId}, ${r.ended ? `ended ${ago(r.ended, now)}` : r.state}, ${r.cwd}, "${r.title || "untitled"}"`;
	return `${head}\n\n${r.transcript}`;
}
