/**
 * session-channel: pi sessions on one machine find, read and message each other through files.
 *
 * Each interactive or RPC session keeps a record in the registry (src/registry.ts), refreshed on agent
 * and turn events and moved to `ended/` on shutdown, and watches its inbox directory.
 * The `sessions` tool lists the other live sessions, condenses the last turns of one (src/transcript.ts),
 * and drops a message file into another's inbox.
 * The receiver injects each message as a custom message framed as a peer's (src/message.ts): steered into
 * a busy run, and starting a turn in an idle session unless it answers a message the receiver sent, or the
 * sender has already woken it RATE_LIMIT times within RATE_WINDOW_MS.
 * Print and JSON runs never register, except a headless `agent run` child (`pi -p` with AGENT_PARENT set):
 * it registers as a child-only session (`childOf`), left out of listings, which drains its inbox only while
 * it works and steers each message into its run without ever starting a turn, so `agent msg <child>` can
 * correct it mid-run; an `--interactive` child registers as any interactive session.
 * The `agent` CLI (agent.ts, src/agent-cli.ts) starts subagents and alarms and messages sessions through
 * the same registry and inboxes.
 */

import { mkdirSync, readdirSync, readFileSync, rmSync, watch, type FSWatcher } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	CUSTOM_TYPE,
	deliveryFor,
	frame,
	notice,
	owedPeers,
	type PeerMessage,
	RATE_LIMIT,
	RATE_WINDOW_MS,
	RateLimiter,
} from "./src/message.ts";
import { formatList, formatRead } from "./src/format.ts";
import { deliverTo, findLive, listSessions, readSession } from "./src/ops.ts";
import { ChildStatusPane, paneTakesStatus } from "./src/child-status.ts";
import { clearEnded, endRecord, inboxDir, type SessionRecord, shortId, stateDir, writeRecord } from "./src/registry.ts";
import { codePoints, MAX_CWD_CHARS, MAX_MESSAGE_CHARS } from "./src/limits.ts";
import { DEFAULT_TURNS, MAX_TURNS } from "./src/transcript.ts";

const POLL_MS = 3_000;
/** pi writes its own root status on agent_settled; the waiting record follows it after this delay. */
const SETTLE_STATUS_DELAY_MS = 100;
const FIRST_DRAIN_MS = 1_000;
const TITLE_CHARS = 60;

const parameters = {
	type: "object",
	properties: {
		action: { type: "string", enum: ["list", "read", "send"] },
		id: { type: "string", description: "Short id of the other session (read, send)." },
		turns: { type: "number", description: `Turns to read (default ${DEFAULT_TURNS}, max ${MAX_TURNS}).` },
		message: { type: "string", description: "Text to send." },
	},
	required: ["action"],
	additionalProperties: false,
} as const;

interface Params {
	action: "list" | "read" | "send";
	id?: string;
	turns?: number;
	message?: string;
}

export default function (pi: ExtensionAPI) {
	const dir = stateDir();
	const host = hostname();
	const home = homedir();
	const sendLimit = new RateLimiter(RATE_LIMIT, RATE_WINDOW_MS);
	const wakeLimit = new RateLimiter(RATE_LIMIT, RATE_WINDOW_MS);

	let me: SessionRecord | undefined;
	let ctxRef: ExtensionContext | undefined;
	let watcher: FSWatcher | undefined;
	let timers: NodeJS.Timeout[] = [];
	let firstUser: string | undefined;
	let draining = false;
	/** Child status records in this pane (OSC 7501), in an interactive session in Rex only. */
	let pane: ChildStatusPane | undefined;
	let lastAssistant: { text: string; error: boolean } | undefined;
	let runGeneration = 0;

	const terminal = () => (process.env.REX_BLOCK ? `rex:${process.env.REX_BLOCK}` : undefined);

	function title(ctx: ExtensionContext): string {
		let name: string | undefined;
		try {
			name = pi.getSessionName() || ctx.sessionManager.getSessionName();
		} catch {
			// no session yet
		}
		if (name) return name;
		if (firstUser === undefined) {
			try {
				for (const e of ctx.sessionManager.getBranch() as any[]) {
					if (e.type !== "message" || e.message?.role !== "user") continue;
					const c = e.message.content;
					const t = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: any) => b?.type === "text").map((b: any) => b.text).join(" ") : "";
					if (t.trim()) {
						firstUser = t.replace(/\s+/g, " ").trim();
						break;
					}
				}
			} catch {
				// leave it for the next refresh
			}
		}
		const t = firstUser ?? "";
		return t.length > TITLE_CHARS ? `${t.slice(0, TITLE_CHARS - 1)}…` : t;
	}

	function refresh(patch: Partial<SessionRecord> = {}): void {
		if (!me || !ctxRef) return;
		try {
			let file: string | undefined;
			try {
				file = ctxRef.sessionManager.getSessionFile();
			} catch {
				// keep the last one
			}
			me = { ...me, ...patch, title: title(ctxRef), sessionFile: file ?? me.sessionFile, lastActivity: new Date().toISOString() };
			writeRecord(dir, me);
		} catch {
			// never throw into pi
		}
	}

	function deliver(msg: PeerMessage): void {
		const ctx = ctxRef;
		if (!ctx) return;
		const wake = !me?.childOf && !msg.reply && wakeLimit.allow(msg.from.sessionId);
		const how = deliveryFor(msg, wake);
		let idle = true;
		try {
			idle = ctx.isIdle();
		} catch {
			// assume idle
		}
		pi.sendMessage({ customType: CUSTOM_TYPE, content: frame(msg, home), display: true, details: msg }, how);
		try {
			ctx.ui.notify(notice(msg, how.triggerTurn || !idle), "info");
		} catch {
			// no UI
		}
	}

	/** A headless child at rest has finished its run and is about to exit: its messages wait for a restart. */
	function atRest(): boolean {
		try {
			return !!ctxRef?.isIdle();
		} catch {
			return true;
		}
	}

	function drain(): void {
		if (!me || draining) return;
		if (me.childOf && atRest()) return;
		draining = true;
		try {
			const box = inboxDir(dir, me.sessionId);
			let names: string[] = [];
			try {
				names = readdirSync(box).filter((n) => n.endsWith(".json")).sort();
			} catch {
				return;
			}
			for (const name of names) {
				const path = join(box, name);
				let msg: PeerMessage | undefined;
				try {
					msg = JSON.parse(readFileSync(path, "utf-8"));
				} catch {
					// unreadable: dropped below
				}
				rmSync(path, { force: true });
				if (msg?.from?.sessionId && typeof msg.body === "string") deliver(msg);
			}
		} catch {
			// next poll
		} finally {
			draining = false;
		}
	}

	function stop(): void {
		pane?.clear();
		pane = undefined;
		lastAssistant = undefined;
		watcher?.close();
		watcher = undefined;
		for (const t of timers) clearTimeout(t);
		timers = [];
		if (me) endRecord(dir, me);
		me = undefined;
		ctxRef = undefined;
		firstUser = undefined;
	}

	function start(ctx: ExtensionContext, childOf?: string): void {
		const sessionId = ctx.sessionManager.getSessionId();
		if (!sessionId) return;
		const now = new Date().toISOString();
		ctxRef = ctx;
		me = {
			sessionId,
			shortId: shortId(sessionId),
			pid: process.pid,
			host,
			cwd: ctx.cwd,
			title: "",
			started: now,
			lastActivity: now,
			state: ctx.isIdle() ? "idle" : "busy",
			terminal: terminal(),
			...(childOf ? { childOf } : {}),
		};
		clearEnded(dir, sessionId);
		refresh();
		const box = inboxDir(dir, sessionId);
		mkdirSync(box, { recursive: true });
		try {
			watcher = watch(box, () => drain());
			watcher.on("error", () => {});
		} catch {
			// the poll covers it
		}
		const poll = setInterval(drain, POLL_MS);
		poll.unref?.();
		const first = setTimeout(drain, FIRST_DRAIN_MS); // messages that arrived during a reload
		first.unref?.();
		timers = [poll, first];
		if (ctx.mode === "tui" && paneTakesStatus(process.env)) {
			const p = new ChildStatusPane(
				(s) => process.stdout.write(s),
				process.env.AGENT_HOME || "/var/tmp/agents",
				sessionId,
				() => pi.getSessionName() || undefined,
			);
			pane = p;
			const tick = () => {
				try {
					p.tick();
				} catch {
					// never throw into pi
				}
			};
			tick();
			const t = setInterval(tick, POLL_MS);
			t.unref?.();
			timers.push(t);
		}
	}

	pi.on("session_start", async (_event, ctx) => {
		try {
			stop();
			if (ctx.mode === "print" || ctx.mode === "json") {
				if (ctx.mode === "print" && process.env.AGENT_PARENT) start(ctx, process.env.AGENT_PARENT);
				return;
			}
			start(ctx);
		} catch {
			// never throw into pi
		}
	});

	pi.on("agent_start", async () => {
		refresh({ state: "busy" });
		runGeneration++; // a settle timer from the previous run must not overwrite this run's status
		pane?.runStarted();
		if (me?.childOf) drain(); // messages that came while a restarted child started
	});
	pi.on("turn_start", async () => refresh({ state: "busy" }));
	pi.on("turn_end", async () => refresh());
	pi.on("message_end", async (event) => {
		const m = event.message as any;
		if (m?.role !== "assistant") return;
		const text = Array.isArray(m.content) ? m.content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("\n") : "";
		lastAssistant = { text, error: m.stopReason === "error" };
	});
	pi.on("agent_settled", async (event) => {
		refresh({ state: "idle" });
		const p = pane;
		if (!p) return;
		const last = lastAssistant;
		const gen = runGeneration;
		const t = setTimeout(() => {
			if (gen !== runGeneration || p !== pane) return;
			try {
				p.settled(event.aborted, last);
			} catch {
				// never throw into pi
			}
		}, SETTLE_STATUS_DELAY_MS);
		t.unref?.();
	});
	pi.on("session_info_changed", async () => refresh());
	pi.on("session_shutdown", async () => {
		try {
			stop();
		} catch {
			// ignore
		}
	});

	const text = (t: string, isError = false) => ({ content: [{ type: "text" as const, text: t }], details: undefined, ...(isError ? { isError } : {}) });

	pi.registerTool({
		name: "sessions",
		label: "Sessions",
		description: [
			"Other pi sessions on this machine.",
			"list: live sessions (short id, state, last activity, cwd, title).",
			"read: the last turns of a live or recently ended session (id, turns).",
			"send: a message to a live session (id, message); it wakes an idle session unless it answers one that session sent you.",
		].join(" "),
		promptSnippet: "List, read or message other pi sessions on this machine",
		promptGuidelines: [
			"Run `sessions list` before editing a shared repo that has uncommitted changes you did not make, and settle who edits what with the session that made them through `sessions send`.",
		],
		parameters: parameters as any,

		async execute(toolCallId, raw, _signal, _onUpdate, ctx) {
			const params = raw as Params;
			const selfId = me?.sessionId ?? ctx.sessionManager.getSessionId();
			const here = { dir, host, home };

			if (params.action === "list") return text(formatList(listSessions(here, selfId).sessions));

			if (!params.id) return text(`${params.action} needs an id.`, true);
			const id = params.id.trim();

			if (params.action === "read") {
				const turns = Math.min(MAX_TURNS, Math.max(1, Math.round(params.turns ?? DEFAULT_TURNS)));
				const r = await readSession(here, id, turns, selfId);
				return r.ok ? text(formatRead(r)) : text(r.error, true);
			}

			if (params.action === "send") {
				if (!me) return text("This session cannot send: only an interactive or RPC main session is registered.", true);
				const body = (params.message ?? "").trim();
				if (!body) return text("send needs a message.", true);
				if (codePoints(body) > MAX_MESSAGE_CHARS) return text(`Not sent: a message holds at most ${MAX_MESSAGE_CHARS} characters.`, true);

				const rec = findLive(here, id, selfId);
				if ("ok" in rec) return text(rec.error, true);
				if (!sendLimit.allow(rec.sessionId))
					return text(`Not sent: ${RATE_LIMIT} messages to ${rec.shortId} within ${RATE_WINDOW_MS / 60_000} minutes already. Ask the user how to proceed.`, true);
				let entries: any[] = [];
				try {
					entries = ctx.sessionManager.getBranch() as any[];
				} catch {
					// no history: not a reply
				}
				const reply = owedPeers(entries, Date.now(), toolCallId).has(rec.sessionId);
				const from = { sessionId: me.sessionId, shortId: me.shortId, cwd: [...me.cwd].slice(-MAX_CWD_CHARS).join(""), title: me.title };
				const sent = deliverTo(here, rec, from, body, reply);
				if (!sent.ok) return text(`Not sent: ${sent.error}`, true);
				const effect = reply
					? "as a reply: it will not start a turn there"
					: sent.state === "busy"
						? "it is busy, so it reads the message before its next model call"
						: "it is idle, so the message starts a turn there";
				return text(`Sent to ${rec.shortId} ("${sent.title || "untitled"}"), ${effect}.`);
			}

			return text(`Unknown action ${String(params.action)}.`, true);
		},
	});
}
