/**
 * Agent tabs in Rex (https://www.superlogical.com/rex/): which session a tab goes to, its label,
 * opening it (here or on another Rex host with `-S <host>`), checking that it runs pi, and closing
 * this pi's own tab. Used by `branch.ts`.
 *
 * On macOS the `rex` CLI is on the PATH only inside a Rex pane, so outside one the app's bundled
 * binary is used.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type Rex = (args: string[]) => Promise<string>;
export type RexSession = { session_id: string; label: string };
export type RexClient = { info?: { kind?: string }; connected_at?: string; session_ids?: string[] };

// Where the macOS app keeps its CLI: the server it installs and updates, then the copy inside the app bundle.
const MAC_APP_REX = [
	join(homedir(), "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex"),
	join(homedir(), "Applications/Rex Beta.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex"),
];

/** `rex` on the PATH, else the macOS app's CLI, else plain `rex` (fails with ENOENT). */
export function rexBin(path = process.env.PATH ?? ""): string {
	if (path.split(":").some((dir) => dir && existsSync(join(dir, "rex")))) return "rex";
	return MAC_APP_REX.find((p) => existsSync(p)) ?? "rex";
}

/** Runs the rex CLI with a 30 s connection timeout (the default 10 s can time out on a slow link to another host). */
export const rex: Rex = (args) =>
	new Promise((resolve, reject) =>
		execFile(rexBin(), ["--timeout", "30s", ...args], { encoding: "utf-8", timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) =>
			error ? reject(new Error(`rex ${args.slice(0, 3).join(" ")}: ${(stderr || error.message).trim()}`)) : resolve(stdout),
		),
	);

const hostArgs = (host?: string) => (host ? ["-S", host] : []);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A session label for comparison: lower case, `-` and `_` as spaces, spaces collapsed. */
export function normLabel(label: string): string {
	return label.toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
}

/** The org of a cwd: the folder right under `~/code` or `~/Documents`, else undefined. */
export function orgOf(cwd: string, home: string): string | undefined {
	for (const root of ["code", "Documents"]) {
		const prefix = `${home}/${root}/`;
		if (cwd.startsWith(prefix)) return cwd.slice(prefix.length).split("/")[0] || undefined;
	}
	return undefined;
}

/**
 * The session a new agent tab goes to: the one named like the cwd's org; else the first session of
 * the app client that connected last; else the first session; undefined only when there is none.
 */
export function pickSession(sessions: RexSession[], clients: RexClient[], org: string | undefined): RexSession | undefined {
	if (!sessions.length) return undefined;
	if (org) {
		const match = sessions.find((s) => normLabel(s.label) === normLabel(org));
		if (match) return match;
	}
	const apps = clients
		.filter((c) => c.info?.kind === "app" && c.session_ids?.length)
		.sort((a, b) => (Date.parse(b.connected_at ?? "") || 0) - (Date.parse(a.connected_at ?? "") || 0));
	for (const client of apps) {
		for (const id of client.session_ids ?? []) {
			const session = sessions.find((s) => s.session_id === id);
			if (session) return session;
		}
	}
	return sessions[0];
}

/** A tab label that names the task and who opened it: `<task> (<origin>)`. */
export function tabLabel(task: string, origin: string): string {
	return `${task.trim() || "pi"} (${origin})`;
}

/** The session on `host` for a tab whose work is in `org` (see pickSession); creates one only when the host has none. */
export async function chooseSession(host: string | undefined, org: string | undefined, run: Rex = rex): Promise<RexSession> {
	const sessions: RexSession[] = JSON.parse(await run([...hostArgs(host), "ls", "--json"]))?.sessions ?? [];
	const clients: RexClient[] = JSON.parse(await run([...hostArgs(host), "client", "ls", "--json"]))?.clients ?? [];
	const picked = pickSession(sessions, clients, org);
	if (picked) return picked;
	const created = JSON.parse(await run([...hostArgs(host), "new", org ?? "agents", "--json"]));
	return { session_id: created.session_id, label: org ?? "agents" };
}

/** Opens `argv` in a new tab; resolves the window and block ids. Without `session` it goes to this pane's session. */
export async function openTab(o: {
	host?: string;
	session?: string;
	label: string;
	argv: string[];
	cwd?: string;
	focus?: boolean;
	run?: Rex;
}): Promise<{ window: string; block: string }> {
	const run = o.run ?? rex;
	const out = await run([
		...hostArgs(o.host), "window", "new", ...(o.session ? ["-s", o.session] : []), o.label,
		`--focus=${o.focus ?? false}`, ...(o.cwd ? ["-c", o.cwd] : []), "--json", "--", ...o.argv,
	]);
	const reply = JSON.parse(out);
	const block = reply?.block_ids?.[0];
	if (!reply?.window_id || !block) throw new Error(`rex window new gave no window or block: ${out.trim()}`);
	return { window: reply.window_id, block };
}

/** Whether the tab's foreground program becomes pi within `waitMs`; false at once when its program has exited. */
export async function runsPi(o: { host?: string; session?: string; block: string; waitMs: number; pollMs?: number; run?: Rex }): Promise<boolean> {
	const run = o.run ?? rex;
	const deadline = Date.now() + o.waitMs;
	while (Date.now() < deadline) {
		try {
			const p = JSON.parse(await run([...hostArgs(o.host), "block", "call", ...(o.session ? ["-s", o.session] : []), "-b", o.block, "process"]));
			if (p?.foreground?.argv0 === "pi" || p?.child?.argv0 === "pi") return true;
			if (p?.last_exit) return false;
		} catch {
			// not answering yet
		}
		await sleep(o.pollMs ?? 1000);
	}
	return false;
}

/** The last lines of a tab's screen, for an error message. */
export async function screenTail(o: { host?: string; session?: string; block: string; lines?: number; run?: Rex }): Promise<string> {
	const run = o.run ?? rex;
	const out = await run([...hostArgs(o.host), "capture", ...(o.session ? ["-s", o.session] : []), "-b", o.block, "--trim"]).catch(() => "");
	return out.trimEnd().split("\n").slice(-(o.lines ?? 5)).join("\n");
}

export async function closeWindow(o: { host?: string; session: string; window: string; run?: Rex }): Promise<void> {
	await (o.run ?? rex)([...hostArgs(o.host), "window", "close", "-s", o.session, o.window]);
}

/** Closes the tab holding this pane (`REX_BLOCK`); false outside Rex. Its pi gets SIGHUP and shuts down. */
export async function closeOwnTab(env: NodeJS.ProcessEnv = process.env, run: Rex = rex): Promise<boolean> {
	const block = env.REX_BLOCK;
	if (!block) return false;
	const info = JSON.parse(await run(["block", "inspect", block, "--json"]));
	const window = info?.block?.window_id;
	if (!info?.session_id || !window) throw new Error(`cannot find the tab of ${block}`);
	await closeWindow({ session: info.session_id, window, run });
	return true;
}
