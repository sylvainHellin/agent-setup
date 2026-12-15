/**
 * Program status records (OSC 7501) for a lead's children, written into the lead's own pane: one record per
 * child (`id=agent/<name>`, `app=pi-agent`), and the lead's root record held at `working` ("waiting on ...")
 * while it rests with children still running, so Rex shows it is not really idle.
 * An ended or lost child's record reads `idle`: a tab shows any done or error record over its working dots,
 * so a finished child would hide that the lead still waits on the others (checked in Rex 1.0.1-preview.2).
 * pi's own reporter writes only the root record and dedupes on the last status it wrote; this module writes
 * the raw sequences itself (format: https://www.superlogical.com/rex/docs/build/program-status).
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isAlive, shortId } from "./registry.ts";

/** A child without a pid yet counts as starting for this long (as in agent-cli.ts), then as lost. */
const START_GRACE_MS = 120_000;
const TASK_CHARS = 80;
const NAME_SEGMENT = /^[A-Za-z0-9_.+-]{1,32}$/;

export interface ChildStatus {
	name: string;
	role: string;
	state: "working" | "done" | "error";
	msg: string;
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

/** One OSC 7501 report; title and msg are base64, as the protocol requires. */
export function osc(f: { state: string; id?: string; app?: string; title?: string; msg?: string }): string {
	const pairs = [`state=${f.state}`];
	if (f.id) pairs.push(`id=${f.id}`);
	if (f.app) pairs.push(`app=${f.app}`);
	if (f.title) pairs.push(`title=${b64(f.title)}`);
	if (f.msg) pairs.push(`msg=${b64(f.msg)}`);
	return `\x1b]7501;${pairs.join(":")}\x1b\\`;
}

/** Whether this pane takes OSC 7501: PI_PROGRAM_STATUS=1, or a Rex block outside tmux; never with PI_PROGRAM_STATUS=0. */
export function paneTakesStatus(env: NodeJS.ProcessEnv): boolean {
	if (env.PI_PROGRAM_STATUS === "0") return false;
	if (env.PI_PROGRAM_STATUS === "1") return true;
	return !!env.REX_BLOCK && !env.TMUX;
}

/** A line that is a heading or bold label reading "Question for you" or "Decision for you". */
export function asksUser(text: string): boolean {
	const label = /^\s*(#{1,6}\s*(\*\*|__)?|\*\*|__)\s*(questions?|decisions?) for you\b/i;
	const alone = /^\s*(questions?|decisions?) for you\s*:?\s*$/i;
	return text.split("\n").some((l) => label.test(l) || alone.test(l));
}

function dur(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (h) return m ? `${h}h${m}m` : `${h}h`;
	if (m) return s % 60 ? `${m}m${s % 60}s` : `${m}m`;
	return `${s}s`;
}

function oneLine(text: string, max: number): string {
	const t = (text.split("\n").find((l) => l.trim()) ?? "").replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** The children this lead started, from its agent directory, with the state each record should show. */
export function childStatuses(agentHome: string, leadId: string, now = Date.now(), alive = isAlive): ChildStatus[] {
	const dir = join(agentHome, shortId(leadId));
	let names: string[] = [];
	try {
		names = readdirSync(dir).filter((n) => n.endsWith(".json"));
	} catch {
		return [];
	}
	const out: ChildStatus[] = [];
	for (const n of names) {
		let r: any;
		try {
			r = JSON.parse(readFileSync(join(dir, n), "utf-8"));
		} catch {
			continue;
		}
		if (r?.kind !== "child" || r.leadId !== leadId || !NAME_SEGMENT.test(String(r.name))) continue;
		const since = Date.parse(r.started ?? r.created);
		if (r.ended) {
			const after = dur(Date.parse(r.ended) - since);
			const ok = r.idleClosed || (r.exitCode === 0 && !r.signal);
			const msg = r.idleClosed ? "closed when idle" : r.signal ? `ended by ${r.signal} after ${after}` : `exited ${r.exitCode} after ${after}`;
			out.push({ name: r.name, role: r.role, state: ok ? "done" : "error", msg });
			continue;
		}
		const running = r.pid ? alive(r.pid) : now - Date.parse(r.created) < START_GRACE_MS;
		out.push(
			running
				? { name: r.name, role: r.role, state: "working", msg: oneLine(String(r.task ?? ""), TASK_CHARS) }
				: { name: r.name, role: r.role, state: "error", msg: "lost: its process is gone without an exit record" },
		);
	}
	return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Keeps a lead pane's child records and its waiting root record current. `tick` re-reads the agent
 * directory (call it on a timer), `settled` after each run of the lead, `runStarted` when one begins.
 */
export class ChildStatusPane {
	private shown = new Map<string, string>();
	private waiting: string | undefined;
	private write: (s: string) => void;
	private agentHome: string;
	private leadId: string;
	private sessionName: () => string | undefined;

	constructor(write: (s: string) => void, agentHome: string, leadId: string, sessionName: () => string | undefined) {
		this.write = write;
		this.agentHome = agentHome;
		this.leadId = leadId;
		this.sessionName = sessionName;
	}

	private running(): string[] {
		return childStatuses(this.agentHome, this.leadId)
			.filter((c) => c.state === "working")
			.map((c) => c.name);
	}

	tick(): void {
		for (const c of childStatuses(this.agentHome, this.leadId)) {
			const state = c.state === "working" ? "working" : "idle";
			const seq = osc({ state, id: `agent/${c.name}`, app: "pi-agent", title: `${c.name} (${c.role})`, msg: c.msg });
			if (this.shown.get(c.name) === seq) continue;
			this.shown.set(c.name, seq);
			this.write(seq);
		}
		if (this.waiting === undefined) return;
		const names = this.running();
		if (!names.length) {
			this.waiting = undefined;
			this.write(osc({ state: "done", app: "pi", msg: this.sessionName() }));
		} else this.showWaiting(names);
	}

	/** After a run settles: hold the root record at working while children run and no question waits for the user. */
	settled(aborted: boolean, lastAssistant: { text: string; error: boolean } | undefined): void {
		if (aborted || lastAssistant?.error || asksUser(lastAssistant?.text ?? "")) return;
		const names = this.running();
		if (names.length) this.showWaiting(names);
	}

	runStarted(): void {
		this.waiting = undefined;
	}

	private showWaiting(names: string[]): void {
		const msg = `waiting on ${names.join(", ")}`;
		if (this.waiting === msg) return;
		this.waiting = msg;
		this.write(osc({ state: "working", app: "pi", msg }));
	}

	/** Clears every child record this pane showed. */
	clear(): void {
		for (const name of this.shown.keys()) this.write(osc({ state: "clear", id: `agent/${name}` }));
		this.shown.clear();
		this.waiting = undefined;
	}
}
