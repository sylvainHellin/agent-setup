/**
 * The three channel actions on this machine's registry, as plain data, for the `sessions` tool and the
 * `agent` CLI.
 */

import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { newMessageId, type Peer, type PeerMessage, tildify } from "./message.ts";
import { inboxDir, listEnded, listLive, resolve, type SessionRecord, writeAtomic } from "./registry.ts";
import { condense, DEFAULT_TURNS } from "./transcript.ts";

export interface Where {
	dir: string;
	host: string;
	home: string;
}

/** A live session as a listing shows it: no pid, no file path. */
export interface Listed {
	sessionId: string;
	shortId: string;
	state: "busy" | "idle";
	lastActivity: string;
	cwd: string;
	title: string;
	terminal?: string;
}

export type Failure = { ok: false; error: string; notFound?: boolean };
export type ListResult = { ok: true; sessions: Listed[] };
export type ReadResult =
	| { ok: true; shortId: string; state: "busy" | "idle"; ended?: string; cwd: string; title: string; transcript: string }
	| Failure;
export type SendResult = { ok: true; shortId: string; title: string; state: "busy" | "idle" } | Failure;

const listed = (r: SessionRecord, home: string): Listed => ({
	sessionId: r.sessionId,
	shortId: r.shortId,
	state: r.state,
	lastActivity: r.lastActivity,
	cwd: tildify(r.cwd, home),
	title: r.title,
	...(r.terminal ? { terminal: r.terminal } : {}),
});

function failed(why: string): Failure {
	return { ok: false, error: why, ...(why.startsWith("No session matches") ? { notFound: true } : {}) };
}

/** The live sessions but the caller; headless `agent run` children (`childOf`) only with `all`. */
export function listSessions(w: Where, selfId?: string, all = false): ListResult {
	return {
		ok: true,
		sessions: listLive(w.dir, w)
			.filter((r) => r.sessionId !== selfId && (all || !r.childOf))
			.map((r) => listed(r, w.home)),
	};
}

/** The condensed last turns of a live or recently ended session. */
export async function readSession(w: Where, id: string, turns = DEFAULT_TURNS, selfId?: string): Promise<ReadResult> {
	const live = listLive(w.dir, w).filter((r) => r.sessionId !== selfId);
	const liveIds = new Set(live.map((r) => r.sessionId));
	const ended = listEnded(w.dir, w).filter((r) => r.sessionId !== selfId && !liveIds.has(r.sessionId));
	const rec = resolve([...live, ...ended], id);
	if (typeof rec === "string") return failed(rec);
	const head = { shortId: rec.shortId, state: rec.state, ...(rec.ended ? { ended: rec.ended } : {}), cwd: tildify(rec.cwd, w.home), title: rec.title };
	if (!rec.sessionFile) return { ok: true, ...head, transcript: "(no session file yet)" };
	let jsonl: string;
	try {
		jsonl = await readFile(rec.sessionFile, "utf-8");
	} catch {
		return failed(`Session ${rec.shortId} has no readable session file.`);
	}
	return { ok: true, ...head, transcript: condense(jsonl, turns) };
}

/** The live record an id names, for a send. */
export function findLive(w: Where, id: string, selfId?: string): SessionRecord | Failure {
	const rec = resolve(
		listLive(w.dir, w).filter((r) => r.sessionId !== selfId),
		id,
	);
	return typeof rec === "string" ? failed(rec) : rec;
}

/**
 * Drops the message into the target's inbox, where its watcher picks it up; only the `agent` CLI's notices
 * set `via`.
 */
export function deliverTo(
	w: Where,
	rec: Pick<SessionRecord, "sessionId" | "shortId" | "title" | "state">,
	from: Peer,
	body: string,
	reply: boolean,
	via?: "agent",
): SendResult {
	const msg: PeerMessage = {
		id: newMessageId(),
		from,
		to: rec.sessionId,
		body,
		reply,
		sent: new Date().toISOString(),
		...(via ? { via } : {}),
	};
	const box = inboxDir(w.dir, rec.sessionId);
	mkdirSync(box, { recursive: true });
	writeAtomic(join(box, `${Date.now()}-${msg.id}.json`), JSON.stringify(msg));
	return { ok: true, shortId: rec.shortId, title: rec.title, state: rec.state };
}
