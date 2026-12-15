/**
 * The per-machine registry of live pi sessions and their inboxes, all plain files:
 *
 *   <dir>/live/<session id>.json    one record per live session, rewritten on activity
 *   <dir>/ended/<session id>.json   the record of a session that ended, kept ENDED_KEEP_MS for `read`
 *   <dir>/inbox/<session id>/*.json messages waiting for that session, one file each
 *
 * `<dir>` is `$PI_SESSION_CHANNEL_DIR`, else `session-channel/` in pi's agent dir.
 * Readers move a live record whose pid is gone (a crash, a SIGKILL) to `ended/`.
 */

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const ENDED_KEEP_MS = 24 * 60 * 60 * 1000;

export interface SessionRecord {
	sessionId: string;
	shortId: string;
	pid: number;
	host: string;
	cwd: string;
	title: string;
	sessionFile?: string;
	/** ISO times. */
	started: string;
	lastActivity: string;
	state: "busy" | "idle";
	/** The Rex block it runs in (`rex:<block id>`), when known. */
	terminal?: string;
	ended?: string;
	/**
	 * Set on a headless `agent run` child (`pi -p`): the lead's session id. It takes messages only while it
	 * works, as steers into its run, and stays out of listings unless asked for all.
	 */
	childOf?: string;
}

export function stateDir(env: NodeJS.ProcessEnv = process.env): string {
	if (env.PI_SESSION_CHANNEL_DIR) return env.PI_SESSION_CHANNEL_DIR;
	return join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "session-channel");
}

/** Six characters from the random end of the session id (pi's ids are UUIDv7, whose head is a timestamp). */
export function shortId(sessionId: string): string {
	const clean = sessionId.toLowerCase().replace(/[^a-z0-9]/g, "");
	return clean.slice(-6) || sessionId;
}

export function isAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

const live = (dir: string) => join(dir, "live");
const ended = (dir: string) => join(dir, "ended");
export const inboxDir = (dir: string, sessionId: string) => join(dir, "inbox", sessionId);

/** Write through a temporary name and rename, so a reader never sees half a file. */
export function writeAtomic(path: string, data: string): void {
	const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	writeFileSync(tmp, data);
	renameSync(tmp, path);
}

export function writeRecord(dir: string, rec: SessionRecord): void {
	mkdirSync(live(dir), { recursive: true });
	writeAtomic(join(live(dir), `${rec.sessionId}.json`), JSON.stringify(rec));
}

/** Moves the record to `ended/`; its inbox goes with the ended record's expiry. */
export function endRecord(dir: string, rec: SessionRecord, now = new Date()): void {
	try {
		mkdirSync(ended(dir), { recursive: true });
		writeAtomic(join(ended(dir), `${rec.sessionId}.json`), JSON.stringify({ ...rec, state: "idle", ended: now.toISOString() }));
	} catch {
		// best effort
	}
	rmSync(join(live(dir), `${rec.sessionId}.json`), { force: true });
}

/** A session that comes back (reload, resume) is live again, not ended. */
export function clearEnded(dir: string, sessionId: string): void {
	rmSync(join(ended(dir), `${sessionId}.json`), { force: true });
}

function readRecords(path: string): SessionRecord[] {
	let names: string[];
	try {
		names = readdirSync(path);
	} catch {
		return [];
	}
	const out: SessionRecord[] = [];
	for (const name of names) {
		if (!name.endsWith(".json")) continue;
		try {
			const rec = JSON.parse(readFileSync(join(path, name), "utf-8"));
			if (rec && typeof rec.sessionId === "string" && typeof rec.pid === "number") out.push(rec);
		} catch {
			// removed meanwhile, or not ours
		}
	}
	return out;
}

const byActivity = (a: SessionRecord, b: SessionRecord) => Date.parse(b.lastActivity) - Date.parse(a.lastActivity);

export interface ReadOptions {
	host: string;
	alive?: (pid: number) => boolean;
	now?: Date;
}

/** Live sessions on this host, most recent first; records of dead pids are moved to `ended/`. */
export function listLive(dir: string, opts: ReadOptions): SessionRecord[] {
	const alive = opts.alive ?? isAlive;
	const out: SessionRecord[] = [];
	for (const rec of readRecords(live(dir))) {
		if (rec.host !== opts.host) continue;
		if (alive(rec.pid)) out.push(rec);
		else endRecord(dir, rec, new Date(rec.lastActivity || Date.now()));
	}
	return out.sort(byActivity);
}

/** Sessions that ended within ENDED_KEEP_MS, most recent first; older records and their inboxes are deleted. */
export function listEnded(dir: string, opts: ReadOptions): SessionRecord[] {
	const now = (opts.now ?? new Date()).getTime();
	const out: SessionRecord[] = [];
	for (const rec of readRecords(ended(dir))) {
		if (rec.host !== opts.host) continue;
		if (now - Date.parse(rec.ended ?? rec.lastActivity) > ENDED_KEEP_MS) {
			rmSync(join(ended(dir), `${rec.sessionId}.json`), { force: true });
			rmSync(inboxDir(dir, rec.sessionId), { recursive: true, force: true });
			continue;
		}
		out.push(rec);
	}
	return out.sort(byActivity);
}

/** The one record a short id or id fragment names, or why there is none. */
export function resolve<T extends Pick<SessionRecord, "sessionId" | "shortId">>(records: T[], query: string): T | string {
	const q = query.trim().toLowerCase();
	if (!q) return "No session id given.";
	const exact = records.filter((r) => r.shortId === q || r.sessionId.toLowerCase() === q);
	if (exact.length === 1) return exact[0];
	const partial = exact.length ? exact : records.filter((r) => r.sessionId.toLowerCase().includes(q));
	if (partial.length === 1) return partial[0];
	if (!partial.length) return `No session matches "${query}".`;
	return `"${query}" is ambiguous: ${partial.map((r) => r.shortId).join(", ")}.`;
}
