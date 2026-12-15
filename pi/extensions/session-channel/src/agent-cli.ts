/**
 * The `agent` CLI for pi sessions (entry point agent.ts, on the PATH through the wrapper bin/agent):
 * subagents as separate pi processes in Rex terminals, alarms, and messages, all through the session-channel
 * inbox of the calling session (`$PI_SESSION_ID`, which pi exports to its bash commands).
 *
 * A child is a record file `<root>/<lead short id>/<name>.json` (root `$AGENT_HOME`, else /var/tmp/agents)
 * beside its report `<name>.md` and pi's stderr `<name>.log`. `agent run` writes the record and starts
 * `rex run -s <session> --focus=false -- node agent.ts _child <record>` in a background tab, capped by a
 * systemd scope where there is one: headless children and alarms go to the machine's Rex session `agents`,
 * an interactive child to the lead's own Rex session. Rex passes the terminal a login shell's environment,
 * not the caller's, so the record carries everything the wrapper needs. The wrapper runs pi and,
 * on any exit of pi, crash and signal included, drops a notice into the lead's inbox with reply false, under
 * a sender id of its own, so it starts a turn in an idle lead whatever other children did.
 * An alarm is the same with `_alarm`, which sleeps first.
 */

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { delimiter, dirname, join, resolve as resolvePath } from "node:path";
import { LIGHT_ROLES, loadRole, MAX_HEAVY, piArgs, roleDirs } from "./agent-roles.ts";
import { formatList, formatRead } from "./format.ts";
import { codePoints, MAX_MESSAGE_CHARS } from "./limits.ts";
import { owedPeers, type Peer, RATE_LIMIT, RATE_WINDOW_MS } from "./message.ts";
import { deliverTo, findLive, listSessions, readSession, type SendResult, type Where } from "./ops.ts";
import { isAlive, listLive, shortId, stateDir, writeAtomic } from "./registry.ts";
import { condense, DEFAULT_TURNS, followLines, MAX_TURNS } from "./transcript.ts";

export const USAGE = `agent: pi subagents in Rex tabs, alarms and messages between pi sessions.
A child's exit (crash included) and an alarm arrive in the calling session as a message that starts a turn.
Headless children and alarms run in background tabs of the Rex session "agents"; rex block capture -b <block>
shows one's screen, rex block close <block> ends it (its exit message still arrives).

  agent run <role> "<task>" [--model m] [--thinking t] [--cwd d] [--name n] [--interactive] [--alarm 30m]
      Start a subagent with a role from ~/.pi/agent/agents/ (scout, researcher, reviewer, worker, or your own).
      Headless pi -p by default, its final message saved as the report; --interactive opens a pi to watch and
      steer (agent msg <name>) in a background tab of the lead's Rex session ("agents" outside Rex).
      Prints the name, the Rex block and the report path. An interactive child at rest for 1h
      (AGENT_IDLE_CLOSE) is closed and the lead told so.
      At most ${MAX_HEAVY} heavy children (any role but scout, researcher and recall) run at once per session.
  agent ls [--session id] [--all] [--json]
                                         this session's children and alarms: state, exit code, report; --all,
                                         or a shell without PI_SESSION_ID, lists every lead's children on this
                                         machine (running, then ended in the last 24h); --json gives the
                                         children (not alarms) as JSON, this session's only unless --all
  agent watch <child> [--session id]     follow a child live: header, last turns, then its session as it grows;
                                         q or Ctrl+C quits; in Rex, shift+cmd+a picks a child to watch
  agent alarm <duration> ["<text>"]      a message to this session after 90s, 10m, 1h30m
  agent msg <session|child> "<text>"     message a pi session (short id or full id) or a child: a running
                                         headless child reads it before its next model call, one that ended
                                         restarts on its own session with the text as its prompt
  agent sessions [--all]                 live pi sessions on this machine; --all adds its headless
                                         children
  agent read <session|child> [--turns n] the last turns of a session or child (default ${DEFAULT_TURNS}, max ${MAX_TURNS})

A <child> is a name, looked up under --session's lead, else this session's children, else the most recently
started child of that name on this machine; <lead short id>/<name> picks one explicitly.`;

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,18}$/;
const REPORT_INLINE_CHARS = 4_000;
const LOG_TAIL_LINES = 15;
const LOG_TAIL_CHARS = 1_500;
/** pi's stderr line for `--session-id` with a new id, in every child's log. */
const NEW_SESSION_WARNING = /^Warning: No project session found with id '[^']*'; creating a new session with that id\.$/;
/** A child without a pid yet counts as starting for this long, then as lost. */
const START_GRACE_MS = 120_000;
/** An interactive child at rest this long is ended by its wrapper (AGENT_IDLE_CLOSE), checked this often (AGENT_IDLE_CHECK). */
const IDLE_CLOSE_MS = 3_600_000;
const IDLE_CHECK_MS = 10 * 60_000;
/** Program status states of a pi at rest. */
const AT_REST = new Set(["idle", "done", "error"]);
/** A lead dir's lock older than this was left by a crashed call; a call waits this long for a held one. */
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 15_000;

export interface Io {
	env: NodeJS.ProcessEnv;
	cwd: string;
	/** Path of agent.ts, which the terminals run. */
	script: string;
	out: (s: string) => void;
	err: (s: string) => void;
}

interface Base {
	name: string;
	leadId: string;
	leadShort: string;
	host: string;
	/** session-channel state dir and home, for the inbox. */
	dir: string;
	home: string;
	cwd: string;
	created: string;
	/** The Rex block (terminal) and Rex session it runs in. */
	block?: string;
	rexSession?: string;
	/** The lead's title when it started, for tab labels and `agent ls --all`. */
	leadTitle?: string;
	pid?: number;
}

export interface ChildRecord extends Base {
	kind: "child";
	role: string;
	interactive: boolean;
	task: string;
	report: string;
	log: string;
	sessionId: string;
	sessionsDir: string;
	pi: string;
	piArgs: string[];
	scope: boolean;
	started?: string;
	ended?: string;
	exitCode?: number;
	signal?: string;
	/** An interactive child's wrapper ends it after this long at rest, checking every idleCheckMs. */
	idleCloseMs?: number;
	idleCheckMs?: number;
	/** Set when the wrapper ended an idle interactive child. */
	idleClosed?: boolean;
	/** How often `agent msg` restarted the child after it ended. */
	restarts?: number;
}

export interface AlarmRecord extends Base {
	kind: "alarm";
	text: string;
	due: string;
	child?: string;
	fired?: string;
	skipped?: string;
}

type AnyRecord = ChildRecord | AlarmRecord;

// ---------------------------------------------------------------- small helpers

export function parseDuration(s: string): number | undefined {
	const t = s.trim().toLowerCase();
	if (/^\d+$/.test(t)) return Number(t) * 1000;
	const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t);
	if (!m || !t) return undefined;
	const ms = (Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000;
	return ms > 0 ? ms : undefined;
}

export function fmtDuration(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
	return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
}

const clock = (iso: string) => {
	const d = new Date(iso);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function which(cmd: string, env: NodeJS.ProcessEnv): string | undefined {
	for (const d of (env.PATH ?? "").split(delimiter)) {
		if (!d) continue;
		const p = join(d, cmd);
		try {
			if (statSync(p).isFile()) return p;
		} catch {
			// next
		}
	}
	return undefined;
}

function readText(path: string): string {
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return "";
	}
}

function readRecord<T extends AnyRecord>(path: string): T | undefined {
	try {
		return JSON.parse(readFileSync(path, "utf-8")) as T;
	} catch {
		return undefined;
	}
}

const saveRecord = (path: string, r: AnyRecord) => writeAtomic(path, JSON.stringify(r, null, 2));

interface Flags {
	positional: string[];
	values: Record<string, string>;
	bools: Set<string>;
}

/** Positional arguments and `--key value` / `--key=value` options; `bools` take no value. */
function parseFlags(argv: string[], valued: string[], bools: string[]): Flags | string {
	const out: Flags = { positional: [], values: {}, bools: new Set() };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "--") {
			out.positional.push(...argv.slice(i + 1));
			break;
		}
		if (!a.startsWith("--") || a === "-") {
			out.positional.push(a);
			continue;
		}
		const eq = a.indexOf("=");
		const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
		if (bools.includes(key)) {
			out.bools.add(key);
			continue;
		}
		if (!valued.includes(key)) return `unknown option --${key}`;
		const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
		if (v === undefined || v === "") return `--${key} needs a value`;
		out.values[key] = v;
	}
	return out;
}

// ---------------------------------------------------------------- context

interface Ctx {
	io: Io;
	env: NodeJS.ProcessEnv;
	root: string;
	w: Where;
	leadId?: string;
}

function context(io: Io): Ctx {
	const env = io.env;
	return {
		io,
		env,
		root: env.AGENT_HOME || "/var/tmp/agents",
		w: { dir: stateDir(env), host: hostname(), home: homedir() },
		leadId: env.PI_SESSION_ID || undefined,
	};
}

const leadDir = (c: Ctx, leadId: string) => join(c.root, shortId(leadId));

function records(c: Ctx, leadId: string): AnyRecord[] {
	const d = leadDir(c, leadId);
	let names: string[] = [];
	try {
		names = readdirSync(d).filter((n) => n.endsWith(".json"));
	} catch {
		return [];
	}
	return names
		.map((n) => readRecord<AnyRecord>(join(d, n)))
		.filter((r): r is AnyRecord => !!r && r.leadId === leadId)
		.sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
}

type ChildState = "starting" | "running" | "exited" | "lost";

export function childState(r: ChildRecord, now = Date.now(), alive = isAlive): ChildState {
	if (r.ended) return "exited";
	if (r.pid) return r.host !== hostname() || alive(r.pid) ? "running" : "lost";
	return now - Date.parse(r.created) < START_GRACE_MS ? "starting" : "lost";
}

function useScope(env: NodeJS.ProcessEnv): boolean {
	if (env.AGENT_SCOPE === "off") return false;
	if (env.AGENT_SCOPE === "on") return true;
	const sock = join(env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`, "systemd", "private");
	return existsSync(sock) && !!which("systemd-run", env);
}

/** The command a Rex tab runs, in a memory-capped systemd scope on Linux (AGENT_MEMORY_MAX, AGENT_MEMORY_SWAP_MAX). */
function wrapCommand(c: Ctx, unit: string, cmd: string[], scope: boolean): string[] {
	if (!scope) return cmd;
	return [
		"systemd-run",
		"--user",
		"--scope",
		"--quiet",
		"--collect",
		"--expand-environment=no",
		"--slice=agents.slice",
		`--unit=${unit}`,
		"-p",
		`MemoryMax=${c.env.AGENT_MEMORY_MAX || "6G"}`,
		"-p",
		`MemorySwapMax=${c.env.AGENT_MEMORY_SWAP_MAX || "2G"}`,
		"-p",
		"OOMPolicy=continue",
		"--",
		...cmd,
	];
}

/** The Rex session that takes headless children and alarms, and interactive children of a lead outside Rex. */
export const AGENTS_SESSION = "agents";
const MAC_REX = join(homedir(), "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS", "rex");

/** The rex CLI: `AGENT_REX`, else `rex` on the PATH, else the macOS app's copy, else `~/.local/bin/rex`. */
export function rexBin(env: NodeJS.ProcessEnv): string {
	if (env.AGENT_REX) return env.AGENT_REX;
	return which("rex", env) ?? [MAC_REX, join(homedir(), ".local", "bin", "rex")].find((p) => existsSync(p)) ?? "rex";
}

/** The short form of a Rex block id that `rex block` commands take, as `rex block ls` shows it. */
export const shortBlock = (block: string) => block.replace(/^block:/, "").slice(-6);

const firstLine = (r: { stderr?: string; stdout?: string; status: number | null }) =>
	((r.stderr || r.stdout || "").trim().split("\n")[0] || `exit ${r.status}`).replace(/^Error: /, "");

/**
 * Starts `cmd` in a background tab of a Rex session: `rex run` with Rex's login shell, which passes the
 * arguments through unchanged; the tab closes when the command ends. The `agents` session is created when
 * missing, under a lock so that concurrent calls make one. The block and session, or why it failed.
 */
function rexRun(c: Ctx, session: string, label: string, cwd: string, cmd: string[]): { block: string; session: string } | string {
	const rex = rexBin(c.env);
	const run = () =>
		spawnSync(rex, ["run", "-s", session, "--focus=false", "--label", label, "-c", cwd, "--json", "--", ...cmd], {
			encoding: "utf-8",
			env: c.env,
			timeout: 20_000,
		});
	const missing = (r: ReturnType<typeof run>) => r.status !== 0 && /session target .* not found/.test(r.stderr ?? "");
	let r: ReturnType<typeof run> = run();
	if (missing(r) && session === AGENTS_SESSION) {
		mkdirSync(c.root, { recursive: true, mode: 0o700 });
		const made = withLock(c.root, () => {
			r = run();
			if (!missing(r)) return undefined;
			const s = spawnSync(rex, ["api", "call", "session.create", JSON.stringify({ label: session })], { encoding: "utf-8", env: c.env, timeout: 20_000 });
			if (s.error) return `could not create the Rex session ${session}: ${s.error.message}`;
			if (s.status !== 0) return `could not create the Rex session ${session}: ${firstLine(s)}`;
			r = run();
			return undefined;
		});
		if (made) return made;
	}
	if (r.error) return `rex failed to start (${rex}): ${r.error.message}`;
	if (r.status !== 0) return `rex run failed (exit ${r.status}): ${firstLine(r)}`;
	try {
		const j = JSON.parse(r.stdout); // pretty-printed over several lines
		const block = Array.isArray(j.block_ids) ? String(j.block_ids[0] ?? "") : "";
		if (block) return { block, session };
	} catch {
		// below
	}
	return `rex run answered without a block id: ${r.stdout.trim().slice(0, 200)}`;
}

/** Where a lead's child opens: an interactive one in the lead's own Rex session when it has one, the rest in `agents`. */
function rexSessionFor(c: Ctx, interactive: boolean): string {
	return interactive && c.env.REX_BLOCK && c.env.REX_SESSION ? c.env.REX_SESSION : AGENTS_SESSION;
}

/** The lead's title in the registry, cut for a tab label. */
function leadTitleOf(c: Ctx, leadId: string): string {
	const t = listLive(c.w.dir, c.w).find((r) => r.sessionId === leadId)?.title ?? "";
	return t.length > 40 ? `${t.slice(0, 39)}…` : t;
}

const tabLabel = (name: string, r: Base) => `${name} (${r.leadTitle || r.leadShort})`;

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Runs `fn` holding the lock `<dir>/.lock` (a directory, since mkdir is atomic), so that concurrent `agent run`
 * calls, which pi makes for one turn's parallel tool calls, count heavy children and claim names one at a time.
 */
function withLock<T>(dir: string, fn: () => T): T {
	const lock = join(dir, ".lock");
	const t0 = Date.now();
	for (;;) {
		try {
			mkdirSync(lock);
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
		}
		try {
			if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
				rmSync(lock, { recursive: true, force: true });
				continue;
			}
		} catch {
			continue; // released meanwhile
		}
		if (Date.now() - t0 > LOCK_WAIT_MS) throw new Error(`another agent call holds ${lock}`);
		sleepSync(10 + Math.random() * 20);
	}
	try {
		return fn();
	} finally {
		rmSync(lock, { recursive: true, force: true });
	}
}

/** Creates the empty record `<dir>/<name>.json` unless it exists: false when another call has the name. */
function claim(dir: string, name: string): boolean {
	try {
		closeSync(openSync(join(dir, `${name}.json`), "wx"));
		return true;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw e;
	}
}

/** Claims the first free `<prefix>-<n>`. */
function claimNext(dir: string, prefix: string): string {
	for (let n = 1; ; n++) if (claim(dir, `${prefix}-${n}`)) return `${prefix}-${n}`;
}

/**
 * Starts a child's wrapper for its record at `path` in a Rex tab and saves the block on the record;
 * the wrapper may already have written its pid. The block and session, or why it failed.
 */
function launchChild(c: Ctx, rec: ChildRecord, path: string): { block: string; session: string } | string {
	const unit = `agent-${rec.leadShort}-${rec.name}`;
	const cmd = wrapCommand(c, unit, [process.execPath, "--no-warnings", c.io.script, "_child", path], rec.scope);
	const started = rexRun(c, rexSessionFor(c, rec.interactive), tabLabel(rec.name, rec), rec.cwd, cmd);
	if (typeof started === "string") return started;
	const latest = readRecord<ChildRecord>(path) ?? rec;
	saveRecord(path, { ...latest, block: started.block, rexSession: started.session });
	return started;
}

/** Where a started child runs, for the line `agent run` prints. */
function whereShown(s: { block: string; session: string }): string {
	const tab = s.session === AGENTS_SESSION ? `a background tab of the Rex session ${AGENTS_SESSION}` : "a background tab of this Rex session";
	return `${tab}, block ${shortBlock(s.block)} (rex block capture -b ${shortBlock(s.block)} shows its screen)`;
}

// ---------------------------------------------------------------- run

function cmdRun(c: Ctx, argv: string[]): number {
	const { io } = c;
	const f = parseFlags(argv, ["model", "thinking", "cwd", "name", "alarm"], ["interactive"]);
	if (typeof f === "string") return usageError(io, f);
	const [roleName, ...rest] = f.positional;
	const task = rest.join(" ").trim();
	if (!roleName || !task) return usageError(io, 'agent run needs a role and a task: agent run <role> "<task>"');
	if (c.env.AGENT_PARENT) return usageError(io, "a subagent starts no subagents: put what you need in your report instead");
	if (!c.leadId) return usageError(io, "agent run needs PI_SESSION_ID, the calling pi session's id (run it from pi's bash tool)");
	const leadId = c.leadId;
	const leadShort = shortId(leadId);

	const cwd = resolvePath(io.cwd, f.values.cwd ?? ".");
	try {
		if (!statSync(cwd).isDirectory()) return usageError(io, `--cwd ${cwd} is not a directory`);
	} catch {
		return usageError(io, `--cwd ${cwd} does not exist`);
	}
	const role = loadRole(roleDirs(cwd, c.env), roleName);
	if (typeof role === "string") return usageError(io, role);
	const alarmMs = f.values.alarm ? parseDuration(f.values.alarm) : undefined;
	if (f.values.alarm && !alarmMs) return usageError(io, `--alarm takes a duration like 90s, 10m or 1h30m, not "${f.values.alarm}"`);

	if (f.values.name && !NAME_RE.test(f.values.name))
		return usageError(io, `--name takes 1 to 19 of a-z 0-9 - _, starting with a letter or digit, not "${f.values.name}"`);
	const pi = c.env.AGENT_PI || which("pi", c.env);
	if (!pi) return fail(io, "Not started: no pi on the PATH.");
	const scope = useScope(c.env);
	const sessionId = randomUUID();
	const sessionsDir =
		c.env.AGENT_SESSIONS_DIR || c.env.PI_CODING_AGENT_SESSION_DIR || join(c.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "sessions");
	const dir = leadDir(c, leadId);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const leadTitle = leadTitleOf(c, leadId);

	/** The record for a claimed name, written while the lock is held so the next call counts it. */
	const record = (name: string): ChildRecord => ({
		kind: "child",
		name,
		role: role.name,
		leadId,
		leadShort,
		leadTitle,
		host: c.w.host,
		dir: c.w.dir,
		home: c.w.home,
		cwd,
		created: new Date().toISOString(),
		interactive: f.bools.has("interactive"),
		task: task.length > 300 ? `${task.slice(0, 299)}…` : task,
		report: join(dir, `${name}.md`),
		log: join(dir, `${name}.log`),
		sessionId,
		sessionsDir,
		pi,
		piArgs: piArgs(role, {
			model: f.values.model,
			thinking: f.values.thinking,
			interactive: f.bools.has("interactive"),
			sessionId,
			bodyFile: join(dir, `${name}.role.md`),
			contextFile: join(dir, `${name}.context.md`),
			task,
		}),
		scope,
		idleCloseMs: (c.env.AGENT_IDLE_CLOSE && parseDuration(c.env.AGENT_IDLE_CLOSE)) || IDLE_CLOSE_MS,
		idleCheckMs: (c.env.AGENT_IDLE_CHECK && parseDuration(c.env.AGENT_IDLE_CHECK)) || IDLE_CHECK_MS,
	});
	let claimed: ChildRecord | string;
	try {
		claimed = withLock(dir, () => {
			if (!LIGHT_ROLES.has(role.name)) {
				const heavy = records(c, leadId).filter(
					(r): r is ChildRecord => r.kind === "child" && !LIGHT_ROLES.has(r.role) && ["starting", "running"].includes(childState(r)),
				);
				if (heavy.length >= MAX_HEAVY)
					return `Not started: ${heavy.length} heavy children already run for this session (${heavy.map((r) => r.name).join(", ")}); at most ${MAX_HEAVY} at once. Wait for one to exit (its message arrives here, agent ls shows them), or use a scout, researcher or recall child.`;
			}
			const name = f.values.name ?? claimNext(dir, role.name);
			if (f.values.name && !claim(dir, name)) return `Not started: this session already has a child or alarm named ${name}; pick another --name.`;
			const r = record(name);
			saveRecord(join(dir, `${name}.json`), r);
			return r;
		});
	} catch (e) {
		return fail(io, `Not started: ${(e as Error).message}`);
	}
	if (typeof claimed === "string") return fail(io, claimed);
	const rec = claimed;
	const { name, report } = rec;
	const bodyFile = join(dir, `${name}.role.md`);
	const contextFile = join(dir, `${name}.context.md`);
	writeAtomic(bodyFile, `${role.body}\n`);
	writeAtomic(
		contextFile,
		[
			"<agent_cli_context>",
			`You are the subagent ${name} (role ${role.name}), started by the \`agent\` CLI from pi session ${leadShort}, which does not see your work until you finish.`,
			f.bools.has("interactive")
				? "The user or that session may watch and steer you here; when you finish, end with your report as your last message."
				: `No human is watching. Your final message is your report: it is saved to ${report} and sent to that session.`,
			"You start no subagents.",
			"</agent_cli_context>",
			"",
		].join("\n"),
	);
	const path = join(dir, `${name}.json`);

	const started = launchChild(c, rec, path);
	if (typeof started === "string") {
		rec.ended = new Date().toISOString();
		rec.exitCode = -1;
		saveRecord(path, { ...rec, task: `${rec.task} [not started: ${started}]` });
		return fail(io, `Not started: ${started}`);
	}

	const lines = [
		`Started ${name} (${role.name}, ${rec.interactive ? "interactive" : "headless"}) in ${whereShown(started)}.`,
		`Report: ${report}`,
		"Its exit, crash included, arrives here as a message; agent ls lists the children.",
	];
	if (alarmMs) {
		const a = startAlarm(c, leadId, alarmMs, `check on ${name}`, name);
		lines.push(typeof a === "string" ? `Alarm not set: ${a}` : `Alarm ${a.name} fires at ${clock(a.due)} if ${name} still runs.`);
	}
	if ("ok" in findLive(c.w, leadId))
		lines.push(`Note: session ${leadShort} is not registered with session-channel (print or JSON mode?), so the message waits in its inbox until it is.`);
	io.out(lines.join("\n"));
	return 0;
}

// ---------------------------------------------------------------- the child wrapper

function leadTarget(w: Where, leadId: string) {
	const live = findLive(w, leadId);
	if (!("ok" in live)) return live;
	return { sessionId: leadId, shortId: shortId(leadId), title: "", state: "idle" as const };
}

/** The last assistant text in a child's session file, for a report pi did not print (an interactive child). */
function lastAssistantText(sessionsDir: string, sessionId: string): string {
	const file = sessionFileOf(sessionsDir, sessionId);
	if (!file) return "";
	let text = "";
	for (const line of readText(file).split("\n")) {
		try {
			const e = JSON.parse(line);
			if (e?.type !== "message" || e.message?.role !== "assistant" || !Array.isArray(e.message.content)) continue;
			const t = e.message.content
				.filter((b: any) => b?.type === "text" && typeof b.text === "string")
				.map((b: any) => b.text)
				.join("\n")
				.trim();
			if (t) text = t;
		} catch {
			// a partial line
		}
	}
	return text;
}

export function sessionFileOf(sessionsDir: string, sessionId: string): string | undefined {
	try {
		for (const sub of readdirSync(sessionsDir)) {
			try {
				const hit = readdirSync(join(sessionsDir, sub)).find((n) => n.endsWith(`_${sessionId}.jsonl`));
				if (hit) return join(sessionsDir, sub, hit);
			} catch {
				// not a dir
			}
		}
	} catch {
		// no sessions dir
	}
	return undefined;
}

export function exitBody(r: ChildRecord, report: string, logText: string, ms: number): string {
	const how = r.idleClosed
		? `was closed after ${fmtDuration(r.idleCloseMs ?? IDLE_CLOSE_MS)} idle; agent msg ${r.name} "<text>" restarts it on its session`
		: r.signal
			? `was ended by ${r.signal} (code ${r.exitCode})`
			: `exited with code ${r.exitCode}`;
	const out = [`Subagent ${r.name} (${r.role}) ${how}${r.idleClosed ? "" : ` after ${fmtDuration(ms)}`}.`, `Report: ${r.report}`];
	if (r.exitCode !== 0 && !r.idleClosed) out.push(`Log: ${r.log}`);
	const rep = report.trim();
	if (!rep) out.push("The report is empty.");
	else if (rep.length <= REPORT_INLINE_CHARS) out.push("--- report ---", rep);
	else out.push("--- report (start) ---", rep.slice(0, REPORT_INLINE_CHARS), `[report cut at ${REPORT_INLINE_CHARS} characters; the full text is in ${r.report}]`);
	if (r.exitCode !== 0 && !r.idleClosed) {
		let tail = logText
			.trim()
			.split("\n")
			.filter((l) => l.trim() && !NEW_SESSION_WARNING.test(l))
			.slice(-LOG_TAIL_LINES)
			.join("\n");
		if (tail.length > LOG_TAIL_CHARS) tail = tail.slice(-LOG_TAIL_CHARS);
		if (tail) out.push("--- log tail ---", tail);
	}
	return out.join("\n");
}

const SIGNALS: Record<string, number> = { SIGHUP: 1, SIGINT: 2, SIGKILL: 9, SIGTERM: 15 };

/**
 * Since when an interactive child's pi has rested, or undefined while it works: the root record of its Rex
 * block's program status (idle, done or error, from its updated_at), else its session file's mtime.
 */
export function restingSince(rec: ChildRecord, env: NodeJS.ProcessEnv): number | undefined {
	if (rec.block) {
		const r = spawnSync(rexBin(env), ["block", "call", "-b", rec.block, "program_status"], { encoding: "utf-8", env, timeout: 20_000 });
		try {
			const root = (JSON.parse(r.stdout).records ?? []).find((x: any) => x && !x.id);
			if (root) return AT_REST.has(root.state) ? Date.parse(root.updated_at) || undefined : undefined;
		} catch {
			// no answer: the session file below
		}
	}
	const file = sessionFileOf(rec.sessionsDir, rec.sessionId);
	if (!file) return undefined;
	try {
		return statSync(file).mtimeMs;
	} catch {
		return undefined;
	}
}

function cmdChild(io: Io, path: string): Promise<number> {
	const rec = readRecord<ChildRecord>(path);
	if (!rec) {
		io.err(`agent: no child record at ${path}`);
		return Promise.resolve(2);
	}
	const t0 = Date.now();
	rec.pid = process.pid;
	rec.started = new Date(t0).toISOString();
	saveRecord(path, { ...(readRecord<ChildRecord>(path) ?? rec), pid: rec.pid, started: rec.started });
	const env = { ...process.env, AGENT_PARENT: rec.leadId, AGENT_NAME: rec.name, ...(rec.scope ? { PI_CAPPED: "1" } : {}) };

	return new Promise((done) => {
		let out: number | undefined;
		let errFd: number | undefined;
		let stdio: any = "inherit";
		if (!rec.interactive) {
			out = openSync(rec.report, "w");
			errFd = openSync(rec.log, "w");
			stdio = ["ignore", out, errFd];
			io.out(`agent: ${rec.name} (${rec.role}) runs headless pi in ${rec.cwd}\nreport: ${rec.report}\nlog: ${rec.log}`);
		}
		let finished = false;
		let idleClosed = false;
		let idleTimer: NodeJS.Timeout | undefined;
		const finish = (code: number, signal?: string) => {
			if (finished) return;
			finished = true;
			if (idleTimer) clearInterval(idleTimer);
			for (const fd of [out, errFd]) if (fd !== undefined) closeSync(fd);
			let report = readText(rec.report);
			if (!report.trim()) {
				const fromSession = lastAssistantText(rec.sessionsDir, rec.sessionId);
				if (fromSession) {
					writeAtomic(rec.report, `${fromSession}\n`);
					report = fromSession;
				}
			}
			const ms = Date.now() - t0;
			const latest = readRecord<ChildRecord>(path) ?? rec;
			const ended: ChildRecord = {
				...latest,
				pid: rec.pid,
				started: rec.started,
				ended: new Date().toISOString(),
				exitCode: code,
				...(signal ? { signal } : {}),
				...(idleClosed ? { idleClosed } : {}),
			};
			saveRecord(path, ended);
			const w: Where = { dir: rec.dir, host: rec.host, home: rec.home };
			const from: Peer = {
				sessionId: `agent-${rec.leadShort}-${rec.name}-${Date.parse(rec.created).toString(36)}`,
				shortId: rec.name,
				cwd: rec.cwd,
				title: `${rec.name} (${rec.role})`,
					};
			try {
				deliverTo(w, leadTarget(w, rec.leadId), from, exitBody(ended, report, readText(rec.log), ms), false, "agent");
			} catch (e) {
				io.err(`agent: could not message session ${rec.leadShort}: ${(e as Error).message}`);
			}
			io.out(`agent: ${rec.name} exited with code ${code} after ${fmtDuration(ms)}; report: ${rec.report}`);
			done(code);
		};
		let child: ReturnType<typeof spawn>;
		try {
			child = spawn(rec.pi, rec.piArgs, { cwd: rec.cwd, stdio, env });
		} catch (e) {
			const line = `agent: pi failed to start: ${(e as Error).message}\n`;
			if (errFd !== undefined) writeSync(errFd, line);
			else io.err(line);
			return finish(127);
		}
		child.on("error", (e) => {
			const line = `agent: pi failed to start: ${e.message}\n`;
			if (errFd !== undefined) writeSync(errFd, line);
			else io.err(line);
			finish(127);
		});
		child.on("close", (code, signal) => finish(code ?? 128 + (SIGNALS[signal ?? ""] ?? 0), signal ?? undefined));
		if (rec.interactive) {
			const closeAfter = rec.idleCloseMs ?? IDLE_CLOSE_MS;
			idleTimer = setInterval(() => {
				const since = restingSince(readRecord<ChildRecord>(path) ?? rec, process.env);
				if (since === undefined || Date.now() - since < closeAfter) return;
				idleClosed = true;
				try {
					child.kill("SIGTERM");
				} catch {
					// already gone
				}
			}, rec.idleCheckMs ?? IDLE_CHECK_MS);
		}
		for (const sig of ["SIGTERM", "SIGHUP", "SIGINT"] as const)
			process.on(sig, () => {
				try {
					child.kill(sig);
				} catch {
					// already gone
				}
			});
	});
}

// ---------------------------------------------------------------- alarms

function startAlarm(c: Ctx, leadId: string, ms: number, text: string, child?: string): AlarmRecord | string {
	const dir = leadDir(c, leadId);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const name = claimNext(dir, "alarm");
	const rec: AlarmRecord = {
		kind: "alarm",
		name,
		leadId,
		leadShort: shortId(leadId),
		leadTitle: leadTitleOf(c, leadId),
		host: c.w.host,
		dir: c.w.dir,
		home: c.w.home,
		cwd: c.io.cwd,
		created: new Date().toISOString(),
		text,
		due: new Date(Date.now() + ms).toISOString(),
		...(child ? { child } : {}),
	};
	const path = join(dir, `${name}.json`);
	saveRecord(path, rec);
	const started = rexRun(c, AGENTS_SESSION, tabLabel(name, rec), c.io.cwd, [process.execPath, "--no-warnings", c.io.script, "_alarm", path]);
	if (typeof started === "string") {
		saveRecord(path, { ...rec, skipped: `not started: ${started}` });
		return started;
	}
	saveRecord(path, { ...(readRecord<AlarmRecord>(path) ?? rec), block: started.block, rexSession: started.session });
	return rec;
}

function cmdAlarm(c: Ctx, argv: string[]): number {
	const [dur, ...rest] = argv;
	if (!dur) return usageError(c.io, 'agent alarm needs a duration: agent alarm 30m ["<text>"]');
	if (!c.leadId) return usageError(c.io, "agent alarm needs PI_SESSION_ID, the calling pi session's id (run it from pi's bash tool)");
	const ms = parseDuration(dur);
	if (!ms) return usageError(c.io, `agent alarm takes a duration like 90s, 10m or 1h30m, not "${dur}"`);
	const a = startAlarm(c, c.leadId, ms, rest.join(" ").trim() || "time to check on the work under way (agent ls)");
	if (typeof a === "string") return fail(c.io, `Alarm not set: ${a}`);
	c.io.out(`Alarm ${a.name} fires at ${clock(a.due)} (in ${fmtDuration(ms)}): ${a.text}\nIt arrives here as a message.`);
	return 0;
}

async function cmdAlarmRun(io: Io, path: string): Promise<number> {
	const rec = readRecord<AlarmRecord>(path);
	if (!rec) {
		io.err(`agent: no alarm record at ${path}`);
		return 2;
	}
	saveRecord(path, { ...rec, pid: process.pid });
	io.out(`agent: alarm ${rec.name} fires at ${clock(rec.due)}: ${rec.text}`);
	const wait = Date.parse(rec.due) - Date.now();
	if (wait > 0) await new Promise((r) => setTimeout(r, wait));
	const latest = readRecord<AlarmRecord>(path) ?? rec;
	let state = "";
	if (rec.child) {
		const child = readRecord<ChildRecord>(join(dirname(path), `${rec.child}.json`));
		if (child?.ended) {
			saveRecord(path, { ...latest, pid: process.pid, skipped: `${rec.child} exited` });
			io.out(`agent: ${rec.child} already exited; alarm ${rec.name} sends nothing.`);
			return 0;
		}
		if (child) state = `\n${rec.child} (${child.role}) still runs, ${fmtDuration(Date.now() - Date.parse(child.started ?? child.created))} in${child.block ? `; rex block capture -b ${shortBlock(child.block)} shows its screen` : ""}; agent read ${rec.child} shows its last turns.`;
	}
	const w: Where = { dir: rec.dir, host: rec.host, home: rec.home };
	const from: Peer = {
		sessionId: `agent-${rec.leadShort}-${rec.name}-${Date.parse(rec.created).toString(36)}`,
		shortId: rec.name,
		cwd: rec.cwd,
		title: `alarm ${rec.name}`,
	};
	const set = fmtDuration(Date.parse(rec.due) - Date.parse(rec.created));
	deliverTo(w, leadTarget(w, rec.leadId), from, `Alarm ${rec.name} (set at ${clock(rec.created)} for ${set}): ${rec.text}${state}`, false, "agent");
	saveRecord(path, { ...latest, pid: process.pid, fired: new Date().toISOString() });
	return 0;
}

// ---------------------------------------------------------------- ls

const blockShown = (r: Base) => (r.block ? shortBlock(r.block) : "-");

function cmdLs(c: Ctx, argv: string[]): number {
	const f = parseFlags(argv, ["session"], ["all", "json"]);
	if (typeof f === "string") return usageError(c.io, f);
	const lead = f.values.session ?? c.leadId;
	if (f.bools.has("all") || !lead) return lsAll(c, f.bools.has("json"));
	if (f.bools.has("json")) return lsAll(c, true, lead);
	const now = Date.now();
	const rows: string[][] = [];
	const mine = f.values.session ? (f.values.session.length <= 6 ? recordsByShort(c, f.values.session) : records(c, lead)) : records(c, lead);
	for (const r of mine) {
		if (r.kind === "child") {
			const st = childState(r, now);
			const state = st === "exited" ? (r.signal ? `ended by ${r.signal}` : `exited ${r.exitCode}`) : st;
			const since = Date.parse(r.started ?? r.created);
			const dur = r.ended ? fmtDuration(Date.parse(r.ended) - since) : fmtDuration(now - since);
			rows.push([r.name, r.role + (r.interactive ? "*" : ""), state, dur, blockShown(r), r.report]);
		} else {
			const state = r.fired ? `fired ${clock(r.fired)}` : r.skipped ? `skipped (${r.skipped})` : `due ${clock(r.due)} (in ${fmtDuration(Date.parse(r.due) - now)})`;
			rows.push([r.name, "alarm", state, "", blockShown(r), r.text]);
		}
	}
	if (!rows.length) {
		c.io.out("No children or alarms for this session.");
		return 0;
	}
	const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
	c.io.out(rows.map((r) => r.map((v, i) => (i === r.length - 1 ? v : v.padEnd(widths[i]))).join("  ")).join("\n"));
	if (rows.some((r) => r[1].endsWith("*"))) c.io.out("* interactive");
	return 0;
}

// ---------------------------------------------------------------- children of every lead

const ALL_KEEP_MS = 24 * 3_600_000;

/** Every child record on this machine, of every lead. */
function allChildren(c: Ctx): ChildRecord[] {
	let leads: string[] = [];
	try {
		leads = readdirSync(c.root);
	} catch {
		return [];
	}
	const out: ChildRecord[] = [];
	for (const lead of leads) {
		let names: string[] = [];
		try {
			names = readdirSync(join(c.root, lead)).filter((n) => n.endsWith(".json"));
		} catch {
			continue;
		}
		for (const n of names) {
			const r = readRecord<AnyRecord>(join(c.root, lead, n));
			if (r?.kind === "child") out.push(r);
		}
	}
	return out;
}

const startedAt = (r: ChildRecord) => Date.parse(r.started ?? r.created);

/** A lead given as a full session id or its short id: the children it started. */
function leadChildren(c: Ctx, lead: string): ChildRecord[] {
	const short = shortId(lead);
	return records(c, lead)
		.concat(lead.length <= 6 ? recordsByShort(c, short) : [])
		.filter((r): r is ChildRecord => r.kind === "child");
}

function recordsByShort(c: Ctx, short: string): AnyRecord[] {
	let names: string[] = [];
	try {
		names = readdirSync(join(c.root, short)).filter((n) => n.endsWith(".json"));
	} catch {
		return [];
	}
	return names.map((n) => readRecord<AnyRecord>(join(c.root, short, n))).filter((r): r is AnyRecord => !!r && r.leadShort === short);
}

const NOT_FOUND_HINT = "agent ls --all lists the children on this machine; <lead short id>/<name> or --session <lead id> picks one.";

/**
 * A child by reference: `<lead short id>/<name>`; else a bare name under --session's lead, else this session's,
 * else the most recently started child of that name on this machine. Undefined when `ref` names no child.
 */
function findChild(c: Ctx, ref: string, session?: string): ChildRecord | string | undefined {
	const slash = /^([a-z0-9]{1,6})\/(.+)$/.exec(ref);
	if (slash) {
		const [, lead, name] = slash;
		const r = NAME_RE.test(name) ? recordsByShort(c, lead).find((x) => x.name === name) : undefined;
		return r?.kind === "child" ? r : `No child ${ref} on this machine; ${NOT_FOUND_HINT}`;
	}
	if (!NAME_RE.test(ref)) return undefined;
	if (session) {
		const r = leadChildren(c, session).find((x) => x.name === ref);
		return r ?? `No child ${ref} under session ${shortId(session)}; ${NOT_FOUND_HINT}`;
	}
	if (c.leadId) {
		const own = childNamed(c, ref);
		if (own) return own;
	}
	return allChildren(c)
		.filter((r) => r.name === ref)
		.sort((a, b) => startedAt(b) - startedAt(a))[0];
}

function stateText(r: ChildRecord, st: ChildState): string {
	return st === "exited" ? (r.signal ? `ended by ${r.signal}` : `exited ${r.exitCode}`) : st;
}

function runTime(r: ChildRecord, now = Date.now()): string {
	return fmtDuration((r.ended ? Date.parse(r.ended) : now) - startedAt(r));
}

const taskLine = (r: ChildRecord) => oneLine(r.task.split("\n").find((l) => l.trim()) ?? "", 80);

function oneLine(text: string, max: number): string {
	const t = text.replace(/\s+/g, " ").trim();
	return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** `agent ls --all`: running children first, newest first, then those ended in the last 24 h; `lead` (an id or
 * its short id) keeps one lead's children, for `agent ls --json` inside a session. */
function lsAll(c: Ctx, json: boolean, lead?: string): number {
	const now = Date.now();
	const rows = allChildren(c)
		.filter((r) => !lead || r.leadId === lead || r.leadShort === lead)
		.map((r) => ({ r, st: childState(r, now) }))
		.filter(({ r, st }) => st === "running" || st === "starting" || now - Date.parse(r.ended ?? r.created) < ALL_KEEP_MS)
		.sort((a, b) => {
			const live = (x: { st: ChildState }) => (x.st === "running" || x.st === "starting" ? 0 : 1);
			return live(a) - live(b) || startedAt(b.r) - startedAt(a.r);
		});
	if (json) {
		c.io.out(
			JSON.stringify(
				rows.map(({ r, st }) => ({
					id: `${r.leadShort}/${r.name}`,
					name: r.name,
					role: r.role,
					interactive: r.interactive,
					state: st,
					stateText: stateText(r, st),
					exitCode: r.exitCode,
					running: runTime(r, now),
					started: r.started ?? r.created,
					ended: r.ended,
					endedMs: r.ended ? Date.parse(r.ended) : undefined,
					lead: r.leadId,
					leadShort: r.leadShort,
					leadTitle: r.leadTitle ?? "",
					task: taskLine(r),
					report: r.report,
					block: r.block,
				})),
			),
		);
		return 0;
	}
	if (!rows.length) {
		c.io.out("No children on this machine in the last 24 hours.");
		return 0;
	}
	const table = rows.map(({ r, st }) => [
		`${r.leadShort}/${r.name}`,
		r.role + (r.interactive ? "*" : ""),
		stateText(r, st),
		runTime(r, now),
		blockShown(r),
		r.leadTitle ? `"${oneLine(r.leadTitle, 40)}"` : "",
	]);
	const widths = table[0].map((_, i) => Math.max(...table.map((t) => t[i].length)));
	c.io.out(table.map((t) => t.map((v, i) => (i === t.length - 1 ? v : v.padEnd(widths[i]))).join("  ").trimEnd()).join("\n"));
	if (rows.some(({ r }) => r.interactive)) c.io.out("* interactive");
	return 0;
}

// ---------------------------------------------------------------- watch

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * `agent watch <child>`: a header, the last turns, then the session file followed live until the child ends;
 * on a terminal it then waits for a key. q or Ctrl+C quits at any time.
 */
async function cmdWatch(c: Ctx, argv: string[]): Promise<number> {
	const f = parseFlags(argv, ["session", "turns"], []);
	if (typeof f === "string") return usageError(c.io, f);
	const [ref] = f.positional;
	if (!ref) return usageError(c.io, "agent watch needs a child: agent watch <name> or <lead short id>/<name>");
	const found = findChild(c, ref, f.values.session);
	if (typeof found === "string") return fail(c.io, found);
	if (!found) return fail(c.io, `No child named ${ref} on this machine; ${NOT_FOUND_HINT}`);
	const turns = Math.min(MAX_TURNS, Math.max(1, Math.round(Number(f.values.turns ?? DEFAULT_TURNS)) || DEFAULT_TURNS));
	const poll = Number(c.env.AGENT_WATCH_POLL) || 500;
	const path = join(c.root, found.leadShort, `${found.name}.json`);
	const { io } = c;

	const tty = process.stdin.isTTY ? process.stdin : undefined;
	let quit = false;
	let key: (() => void) | undefined;
	if (tty) {
		tty.setRawMode(true);
		tty.resume();
		tty.on("data", (d: Buffer) => {
			const k = d.toString();
			if (k === "q" || k === "\u0003") quit = true;
			key?.();
		});
	}
	const done = (code: number) => {
		if (tty) {
			tty.setRawMode(false);
			tty.pause();
		}
		return code;
	};

	let rec = found;
	const st0 = childState(rec);
	io.out(`${rec.leadShort}/${rec.name} (${rec.role}${rec.interactive ? ", interactive" : ""}), ${stateText(rec, st0)}, ${runTime(rec)}${rec.leadTitle ? `, for "${oneLine(rec.leadTitle, 60)}"` : ""}`);
	io.out(`Task: ${taskLine(rec)}`);

	let file: string | undefined;
	let offset = 0;
	let partial = "";
	const readNew = (): string[] => {
		if (!file) return [];
		let size = 0;
		try {
			size = statSync(file).size;
		} catch {
			return [];
		}
		if (size <= offset) return [];
		const buf = Buffer.alloc(size - offset);
		const fd = openSync(file, "r");
		try {
			readSync(fd, buf, 0, buf.length, offset);
		} finally {
			closeSync(fd);
		}
		offset = size;
		const text = partial + buf.toString("utf-8");
		const lines = text.split("\n");
		partial = lines.pop() ?? "";
		return lines.filter((l) => l.trim());
	};

	for (;;) {
		if (quit) return done(0);
		const latest = readRecord<ChildRecord>(path) ?? rec;
		rec = latest;
		const st = childState(rec);
		if (!file) {
			file = sessionFileOf(rec.sessionsDir, rec.sessionId);
			if (file) {
				const lines = readNew();
				io.out(`\n${condense(lines.join("\n"), turns)}\n`);
			} else if (st === "exited" || st === "lost") {
				io.out("\n(no session file)\n");
			}
		} else {
			for (const l of readNew()) for (const o of followLines(l)) io.out(o);
		}
		if (st === "exited" || st === "lost") break;
		await sleep(poll);
	}
	for (const l of readNew()) for (const o of followLines(l)) io.out(o);
	const st = childState(rec);
	io.out(
		st === "lost"
			? `\n${rec.name} is gone without an exit record (lost).`
			: `\n${rec.name} ${stateText(rec, st)} after ${runTime(rec)}${rec.idleClosed ? " (closed when idle)" : ""}; report ${rec.report}`,
	);
	if (tty && !quit) {
		io.out("Press any key to close.");
		await new Promise<void>((r) => (key = r));
	}
	return done(0);
}

// ---------------------------------------------------------------- msg, sessions, read

function childNamed(c: Ctx, name: string): ChildRecord | undefined {
	if (!c.leadId || !NAME_RE.test(name)) return undefined;
	const r = readRecord<AnyRecord>(join(leadDir(c, c.leadId), `${name}.json`));
	return r?.kind === "child" && r.leadId === c.leadId ? r : undefined;
}

/** This session's children by name, to their session ids. */
function childNames(c: Ctx): Map<string, string> {
	if (!c.leadId) return new Map();
	return new Map(records(c, c.leadId).flatMap((r) => (r.kind === "child" ? [[r.name, r.sessionId] as const] : [])));
}

/**
 * The caller as a sender: its live record when registered, else what the environment says. A caller without
 * a pi session sends as "agent-cli": an id that stays the same from call to call, so the send limit here and
 * the receiver's per-sender wake limit hold.
 */
function caller(c: Ctx): Peer {
	if (c.leadId) {
		const rec = listLive(c.w.dir, c.w).find((r) => r.sessionId === c.leadId);
		const sid = c.leadId;
		return {
			sessionId: sid,
			shortId: shortId(sid),
			cwd: rec?.cwd ?? c.io.cwd,
			title: rec?.title ?? (c.env.AGENT_NAME ? `subagent ${c.env.AGENT_NAME}` : ""),
		};
	}
	return { sessionId: "agent-cli", shortId: "agentcli", cwd: c.io.cwd, title: "agent CLI (shell)" };
}

/** Entries of the caller's session file whose replies count, without the assistant message being run now. */
function settledEntries(file: string | undefined): any[] {
	if (!file) return [];
	const entries: any[] = [];
	for (const line of readText(file).split("\n")) {
		try {
			const e = JSON.parse(line);
			if (e && typeof e === "object") entries.push(e);
		} catch {
			// a partial line
		}
	}
	const lastMsg = entries.findLastIndex((e) => e.type === "message");
	if (lastMsg >= 0 && entries[lastMsg].message?.role === "assistant") entries.splice(lastMsg, 1);
	return entries;
}

/** Sends per sender and target within RATE_WINDOW_MS, kept in a file since each call is a new process. */
function allowSend(c: Ctx, from: string, to: string): boolean {
	const path = join(c.root, "sends.json");
	let log: Record<string, number[]> = {};
	try {
		log = JSON.parse(readFileSync(path, "utf-8"));
	} catch {
		// none yet
	}
	const now = Date.now();
	for (const k of Object.keys(log)) {
		log[k] = log[k].filter((t) => now - t < RATE_WINDOW_MS);
		if (!log[k].length) delete log[k];
	}
	const key = `${from}>${to}`;
	const recent = log[key] ?? [];
	if (recent.length >= RATE_LIMIT) return false;
	log[key] = [...recent, now];
	mkdirSync(c.root, { recursive: true, mode: 0o700 });
	writeAtomic(path, JSON.stringify(log));
	return true;
}

/**
 * Restarts an ended child on its own pi session with the text as its prompt: same role, model, thinking, cwd
 * and system prompt files, `--session-id` resuming its session. Counts against the heavy-children limit.
 */
function restartChild(c: Ctx, child: ChildRecord, text: string): number {
	const { io } = c;
	const dir = leadDir(c, child.leadId);
	const path = join(dir, `${child.name}.json`);
	const sep = child.piArgs.lastIndexOf("--");
	const args = sep >= 0 ? [...child.piArgs.slice(0, sep), "--", text.startsWith("@") ? `Message:\n${text}` : text] : child.piArgs;
	let claimed: ChildRecord | string;
	try {
		claimed = withLock(dir, () => {
			const latest = readRecord<ChildRecord>(path) ?? child;
			if (!["exited", "lost"].includes(childState(latest))) return `Not restarted: ${child.name} runs again already.`;
			if (!LIGHT_ROLES.has(latest.role)) {
				const heavy = records(c, child.leadId).filter(
					(r): r is ChildRecord => r.kind === "child" && !LIGHT_ROLES.has(r.role) && ["starting", "running"].includes(childState(r)),
				);
				if (heavy.length >= MAX_HEAVY)
					return `Not restarted: ${heavy.length} heavy children already run for this session (${heavy.map((r) => r.name).join(", ")}); at most ${MAX_HEAVY} at once.`;
			}
			const { ended: _e, exitCode: _x, signal: _s, idleClosed: _i, pid: _p, started: _t, block: _b, ...rest } = latest;
			const next: ChildRecord = { ...rest, piArgs: args, created: new Date().toISOString(), restarts: (latest.restarts ?? 0) + 1 };
			saveRecord(path, next);
			return next;
		});
	} catch (e) {
		return fail(io, `Not restarted: ${(e as Error).message}`);
	}
	if (typeof claimed === "string") return fail(io, claimed);
	const started = launchChild(c, claimed, path);
	if (typeof started === "string") {
		saveRecord(path, { ...claimed, ended: new Date().toISOString(), exitCode: -1 });
		return fail(io, `Not restarted: ${started}`);
	}
	io.out(
		`Restarted ${child.name} (${child.role}, ${child.interactive ? "interactive" : "headless"}) on its session with your message, in ${whereShown(started)}.\nIts exit arrives here as a message again.`,
	);
	return 0;
}

async function cmdMsg(c: Ctx, argv: string[]): Promise<number> {
	const { io } = c;
	const [rawTarget, ...rest] = argv;
	const body = rest.join(" ").trim();
	if (!rawTarget || !body) return usageError(io, 'agent msg needs a session and a text: agent msg <session> "<text>"');
	if (codePoints(body) > MAX_MESSAGE_CHARS) return fail(io, `Not sent: a message holds at most ${MAX_MESSAGE_CHARS} characters.`);
	const from = caller(c);
	const child = childNamed(c, rawTarget);
	if (child && ["exited", "lost"].includes(childState(child))) return restartChild(c, child, body);
	const id = child ? child.sessionId : rawTarget;
	const rec = findLive(c.w, id, c.leadId);
	if ("ok" in rec) return fail(io, `Not sent: ${rec.error}${child ? ` (${child.name} has not registered its session yet; try again in a few seconds)` : ""}`);
	const shown = rec.shortId;
	if (!allowSend(c, from.sessionId, rec.sessionId))
		return fail(io, `Not sent: ${RATE_LIMIT} messages to ${shown} within ${RATE_WINDOW_MS / 60_000} minutes already. Ask the user how to proceed.`);
	const reply = owedPeers(settledEntries(c.env.PI_SESSION_FILE), Date.now(), undefined, childNames(c)).has(rec.sessionId);
	const sent = deliverTo(c.w, rec, from, body, reply);
	if (!sent.ok) return fail(io, `Not sent: ${sent.error}`);
	// A headless child (childOf) never starts a turn for a message: it steers it into its running run.
	const effect = rec.childOf
		? sent.state === "busy"
			? "a headless child at work, so it reads the message before its next model call"
			: "a headless child between runs, so the message waits for its next run"
		: reply
			? "as a reply: it will not start a turn there"
			: sent.state === "busy"
				? "it is busy, so it reads the message before its next model call"
				: "it is idle, so the message starts a turn there";
	io.out(`Sent to ${child ? `${child.name}, ` : ""}${shown} ("${sent.title || "untitled"}"), ${effect}.`);
	return 0;
}

async function cmdSessions(c: Ctx, argv: string[]): Promise<number> {
	const f = parseFlags(argv, [], ["all"]);
	if (typeof f === "string") return usageError(c.io, f);
	c.io.out(formatList(listSessions(c.w, c.leadId, f.bools.has("all")).sessions));
	return 0;
}

async function cmdRead(c: Ctx, argv: string[]): Promise<number> {
	const f = parseFlags(argv, ["turns", "session"], []);
	if (typeof f === "string") return usageError(c.io, f);
	const [id] = f.positional;
	if (!id) return usageError(c.io, "agent read needs a session id or a child's name");
	const turns = Math.min(MAX_TURNS, Math.max(1, Math.round(Number(f.values.turns ?? DEFAULT_TURNS)) || DEFAULT_TURNS));
	const child = findChild(c, id, f.values.session);
	if (typeof child === "string") return fail(c.io, child);
	if (child) {
		const file = sessionFileOf(child.sessionsDir, child.sessionId);
		const st = childState(child);
		const head = `Child ${child.name} (${child.role}), ${st === "exited" ? `exited ${child.exitCode}` : st}, ${child.cwd}`;
		if (!file) {
			c.io.out(`${head}\n\n(no session file yet)`);
			return 0;
		}
		c.io.out(`${head}\n\n${condense(readText(file), turns)}`);
		return 0;
	}
	const r = await readSession(c.w, id, turns, c.leadId);
	if (!r.ok) return fail(c.io, r.error);
	c.io.out(formatRead(r));
	return 0;
}

// ---------------------------------------------------------------- entry

function usageError(io: Io, why: string): number {
	io.err(`agent: ${why}`);
	return 2;
}

function fail(io: Io, why: string): number {
	io.err(why);
	return 1;
}

export async function main(argv: string[], io: Io): Promise<number> {
	const [cmd, ...rest] = argv;
	if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
		(cmd ? io.out : io.err)(USAGE);
		return cmd ? 0 : 2;
	}
	if (rest.includes("--help") || rest.includes("-h")) {
		io.out(USAGE);
		return 0;
	}
	if (cmd === "_child") return cmdChild(io, rest[0]);
	if (cmd === "_alarm") return cmdAlarmRun(io, rest[0]);
	const c = context(io);
	switch (cmd) {
		case "run":
			return cmdRun(c, rest);
		case "alarm":
			return cmdAlarm(c, rest);
		case "ls":
			return cmdLs(c, rest);
		case "watch":
			return cmdWatch(c, rest);
		case "msg":
			return cmdMsg(c, rest);
		case "sessions":
			return cmdSessions(c, rest);
		case "read":
			return cmdRead(c, rest);
		default:
			io.err(`agent: unknown command ${cmd}\n${USAGE}`);
			return 2;
	}
}
