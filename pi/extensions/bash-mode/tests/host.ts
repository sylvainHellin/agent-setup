// A stand-in for pi's extension host: it records what the extension registers and sends, and lets a
// test fire the events pi would fire. pi itself is the system boundary of an extension, so this is the
// one thing the tests replace; the shell, the files and the processes are real.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Handler = (event: any, ctx: any) => any;

export interface Sent {
	message: { customType: string; content: string; display?: boolean; details?: any };
	options?: { deliverAs?: string; triggerTurn?: boolean };
}

export function makeHost(
	opts: {
		flag?: boolean;
		normal?: boolean;
		entries?: any[];
		hasUI?: boolean;
		tools?: string[];
		active?: string[];
		cwd?: string;
		/** A session pi keeps in memory only (`--no-session`). */
		inMemory?: boolean;
		/** The header's parentSession: set for a fork. */
		parentSession?: string;
	} = {},
) {
	const handlers = new Map<string, Handler[]>();
	const tools = new Map<string, any>();
	const commands = new Map<string, any>();
	// Entries the session holds: the given ones, then what the extension appends, as pi's session manager keeps them.
	const entries = [...(opts.entries ?? [])];
	const flags = new Map<string, any>();
	const sent: Sent[] = [];
	const appended: { customType: string; data: any }[] = [];
	const registered = opts.tools ?? [
		"read", "bash", "edit", "write", "codemode", "python", "sessions", "hide_declarations", "smart_compact", "prune",
	];
	// `active` stands for the loadout pi restores from a resumed session's transcript before session_start.
	let active = [...(opts.active ?? registered)];
	const pi = {
		registerFlag(name: string, o: any) {
			flags.set(name, o.default);
		},
		getFlag(name: string) {
			if (name === "bash" && opts.flag !== undefined) return opts.flag;
			if (name === "normal" && opts.normal !== undefined) return opts.normal;
			return flags.get(name);
		},
		on(event: string, h: Handler) {
			handlers.set(event, [...(handlers.get(event) ?? []), h]);
		},
		registerTool(def: any) {
			tools.set(def.name, def);
		},
		registerCommand(name: string, def: any) {
			commands.set(name, def);
		},
		getAllTools: () => registered.map((name) => ({ name })),
		getActiveTools: () => [...active],
		setActiveTools(names: string[]) {
			active = names.filter((n) => registered.includes(n));
		},
		sendMessage(message: any, options?: any) {
			sent.push({ message, options });
		},
		appendEntry(customType: string, data: any) {
			appended.push({ customType, data });
			entries.push({ type: "custom", customType, data });
		},
	};
	const cwd = opts.cwd ?? mkdtempSync(join(tmpdir(), "bash-mode-cwd-"));
	const ctx = {
		cwd,
		hasUI: opts.hasUI ?? true,
		mode: opts.hasUI === false ? "print" : "tui",
		sessionManager: {
			getEntries: () => entries,
			getSessionId: () => "test-session-id",
			getSessionFile: (): string | undefined => (opts.inMemory ? undefined : "/var/tmp/bash-mode-test-session.jsonl"),
			getHeader: () => ({ type: "session", id: "test-session-id", parentSession: opts.parentSession }),
		},
		ui: { notify() {} },
	};
	const fire = async (event: string, payload: any = {}) => {
		let last: any;
		for (const h of handlers.get(event) ?? []) last = await h({ type: event, ...payload }, ctx);
		return last;
	};
	return {
		pi,
		ctx,
		cwd,
		sent,
		appended,
		fire,
		tool: (name: string) => tools.get(name),
		/** Runs a registered slash command the way pi does. */
		command: (name: string, args = "") => commands.get(name).handler(args, ctx),
		activeTools: () => [...active],
	};
}

/** Runs the registered bash tool the way pi calls it. */
export function runBash(host: ReturnType<typeof makeHost>, params: { command: string; timeout?: number }, signal?: AbortSignal) {
	return host.tool("bash").execute("call-1", params, signal, undefined, host.ctx);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor<T>(probe: () => T | undefined, ms = 10_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = probe();
		if (v) return v;
		if (Date.now() > end) throw new Error("timed out waiting");
		await sleep(50);
	}
}

export const textOf = (result: any) => (result.content ?? []).map((b: any) => b.text ?? "").join("");
