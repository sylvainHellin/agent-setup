/**
 * The `agent` CLI (agent.ts): subagents as separate pi processes in Rex tabs, whose exit reaches the
 * calling session's inbox, plus alarms, messages and the stand-ins for the `sessions` tool.
 * rex and pi are stubs that log their argv; the child and alarm wrappers run for real.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { homedir, hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { inboxDir, type SessionRecord, shortId, writeRecord } from "../src/registry.ts";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "agent.ts");
const BASE = existsSync("/var/tmp") ? "/var/tmp" : tmpdir();
const LEAD = "01a26527-e11c-7278-9db2-a8a1f1a90ba6";
const LEAD_SHORT = shortId(LEAD);
const NOW = new Date().toISOString();

const SCOUT = `---
name: scout
description: Fast read-only scout.
tools: read, bash, grep, find, ext:builtin:codemode, ext:python-repl/python
model: anthropic/claude-sonnet-5-5
thinking: medium
max_turns: 15
prompt_mode: replace
skills: false
exclude_extensions: smart-compact
---

You are a scout. Report paths with line numbers.
`;

const WORKER = `---
name: worker
description: Implementation worker.
tools: read, write, edit, bash, ext:builtin:codemode
model: anthropic/claude-opus-5-5
thinking: high
prompt_mode: append
skills: true
---

You are an implementation worker.
`;

const REVIEWER = WORKER.replace(/worker/g, "reviewer").replace("prompt_mode: append", "prompt_mode: replace");

/**
 * rex stub: logs its argv as one JSON line; `run` answers like `rex run --json` with a new block id, or fails
 * for a missing `agents` session while STUB_REX_NO_AGENTS is set and `api call session.create` has not made it;
 * `block call` answers with the file STUB_REX_STATUS, else no records; STUB_REX_FAIL fails every call.
 */
const REX_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_REX_LOG, JSON.stringify(argv) + "\\n");
if (process.env.STUB_REX_FAIL) { process.stderr.write("Error: no server\\n"); process.exit(1); }
const made = process.env.STUB_REX_SESSIONS;
if (argv[0] === "run") {
	const s = argv[argv.indexOf("-s") + 1];
	const exists = fs.existsSync(made) && fs.readFileSync(made, "utf-8").split("\\n").includes(s);
	if (process.env.STUB_REX_NO_AGENTS && s === "agents" && !exists) { process.stderr.write('Error: session target "agents" not found\\n'); process.exit(3); }
	const n = fs.readFileSync(process.env.STUB_REX_LOG, "utf-8").split("\\n").filter(Boolean).length;
	process.stdout.write(JSON.stringify({ window_id: "window:w", block_ids: ["block:01a2-0000-0000000" + String(n).padStart(5, "0")], revision: 1 }, null, 2) + "\\n");
} else if (argv[0] === "api" && argv[2] === "session.create") {
	fs.appendFileSync(made, JSON.parse(argv[3]).label + "\\n");
	process.stdout.write('{"session_id":"session:new"}\\n');
} else if (argv[0] === "block" && argv[1] === "call") {
	const f = process.env.STUB_REX_STATUS;
	process.stdout.write(f && fs.existsSync(f) ? fs.readFileSync(f, "utf-8") : '{"records":[]}');
}
`;

/**
 * pi stub: logs argv, prints a report, optionally writes a session file, exits with STUB_PI_EXIT;
 * with STUB_PI_SLEEP it only waits that many milliseconds, for a signal.
 */
const PI_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.STUB_PI_LOG, JSON.stringify({ argv, cwd: process.cwd(), parent: process.env.AGENT_PARENT || "", capped: process.env.PI_CAPPED || "", pid: process.pid }) + "\\n");
if (process.env.STUB_PI_SLEEP) {
	setTimeout(() => process.exit(0), Number(process.env.STUB_PI_SLEEP));
	return;
}
const sid = argv[argv.indexOf("--session-id") + 1];
if (process.env.STUB_PI_SESSIONS) {
	const d = path.join(process.env.STUB_PI_SESSIONS, "--stub--");
	fs.mkdirSync(d, { recursive: true });
	const lines = [
		{ type: "session", id: sid },
		{ type: "message", id: "e1", parentId: null, timestamp: "2026-12-11T10:00:00.000Z", message: { role: "user", content: "the task" } },
		{ type: "message", id: "e2", parentId: "e1", message: { role: "assistant", content: [{ type: "text", text: "Final report from the session file." }] } },
	];
	fs.writeFileSync(path.join(d, "2026-12-11T10-00-00-000Z_" + sid + ".jsonl"), lines.map((l) => JSON.stringify(l)).join("\\n") + "\\n");
}
process.stderr.write("Warning: No project session found with id '" + sid + "'; creating a new session with that id.\\n");
process.stderr.write("stub pi log line\\n");
if (!argv.includes("-p")) process.exit(Number(process.env.STUB_PI_EXIT || 0));
process.stdout.write(process.env.STUB_PI_REPORT ?? "Found it in src/x.ts:12.\\n");
process.exit(Number(process.env.STUB_PI_EXIT || 0));
`;

function rec(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
	return {
		sessionId: id,
		shortId: shortId(id),
		pid: process.pid,
		host: hostname(),
		cwd: join(homedir(), "project"),
		title: `Session ${shortId(id)}`,
		started: NOW,
		lastActivity: NOW,
		state: "idle",
		...over,
	};
}

const roots: string[] = [];
after(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function setup() {
	const root = mkdtempSync(join(BASE, "agent-cli-test-"));
	roots.push(root);
	writeFileSync(join(root, "package.json"), '{"type": "commonjs"}\n'); // the stubs use require, whatever package.json sits above
	const d = (n: string) => {
		mkdirSync(join(root, n), { recursive: true });
		return join(root, n);
	};
	const roles = d("roles");
	writeFileSync(join(roles, "scout.md"), SCOUT);
	writeFileSync(join(roles, "worker.md"), WORKER);
	writeFileSync(join(roles, "reviewer.md"), REVIEWER);
	const bin = d("bin");
	writeFileSync(join(bin, "rex"), REX_STUB);
	writeFileSync(join(bin, "pi"), PI_STUB);
	chmodSync(join(bin, "rex"), 0o755);
	chmodSync(join(bin, "pi"), 0o755);
	const reg = d("registry");
	writeRecord(reg, rec(LEAD, { title: "Lead session" }));
	writeRecord(reg, rec("0002-bbbbbb", { title: "Other session" }));
	const work = d("work");
	const env: NodeJS.ProcessEnv = {
		PATH: process.env.PATH,
		HOME: process.env.HOME,
		PI_SESSION_ID: LEAD,
		PI_SESSION_CHANNEL_DIR: reg,
		AGENT_HOME: d("agents"),
		AGENT_ROLES_DIR: roles,
		AGENT_SESSIONS_DIR: d("sessions"),
		AGENT_REX: join(bin, "rex"),
		AGENT_PI: join(bin, "pi"),
		AGENT_SCOPE: "off",
		STUB_REX_LOG: join(root, "rex.log"),
		STUB_REX_SESSIONS: join(root, "rex-sessions"),
		STUB_PI_LOG: join(root, "pi.log"),
	};
	return { root, reg, work, env, agents: env.AGENT_HOME as string, sessions: env.AGENT_SESSIONS_DIR as string };
}

type Setup = ReturnType<typeof setup>;

function agent(s: Setup, args: string[], extra: NodeJS.ProcessEnv = {}, cwd = s.work) {
	const r = spawnSync(process.execPath, ["--no-warnings", CLI, ...args], { cwd, env: { ...s.env, ...extra }, encoding: "utf-8" });
	return { code: r.status, out: r.stdout, err: r.stderr };
}

/** Several `agent` calls started at once, as pi runs one turn's tool calls in parallel. */
function agentsAtOnce(s: Setup, calls: string[][]): Promise<{ code: number | null; out: string; err: string }[]> {
	return Promise.all(
		calls.map(
			(args) =>
				new Promise<{ code: number | null; out: string; err: string }>((done) => {
					const p = spawn(process.execPath, ["--no-warnings", CLI, ...args], { cwd: s.work, env: s.env });
					let out = "";
					let err = "";
					p.stdout.on("data", (d) => (out += d));
					p.stderr.on("data", (d) => (err += d));
					p.on("close", (code) => done({ code, out, err }));
				}),
		),
	);
}

const lines = (path: string) =>
	existsSync(path)
		? readFileSync(path, "utf-8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];

const rexCalls = (s: Setup): string[][] => lines(join(s.root, "rex.log"));
/** The `rex run` calls: one per child or alarm started. */
const runCalls = (s: Setup): string[][] => rexCalls(s).filter((c) => c[0] === "run");

const piCalls = (s: Setup): { argv: string[]; cwd: string; parent: string; capped: string; pid: number }[] => lines(join(s.root, "pi.log"));

/** What Rex was asked to run: argv after `--`, its -c, and only the stub's env, since Rex passes no caller env. */
function job(s: Setup, call: string[], extra: NodeJS.ProcessEnv = {}) {
	const argv = call.slice(call.indexOf("--") + 1);
	const cwd = call[call.indexOf("-c") + 1];
	const env = { PATH: process.env.PATH, HOME: process.env.HOME, STUB_PI_LOG: s.env.STUB_PI_LOG, ...extra };
	return { argv, cwd, env };
}

/** Runs what Rex was asked to run, as Rex would in the tab. */
function runJob(s: Setup, call: string[], extra: NodeJS.ProcessEnv = {}) {
	const { argv, cwd, env } = job(s, call, extra);
	const r = spawnSync(argv[0], argv.slice(1), { cwd, env, encoding: "utf-8" });
	return { code: r.status, out: r.stdout, err: r.stderr };
}

async function until(cond: () => boolean, what: string, ms = 10_000) {
	const t0 = Date.now();
	while (!cond()) {
		if (Date.now() - t0 > ms) assert.fail(`timed out waiting for ${what}`);
		await new Promise((r) => setTimeout(r, 20));
	}
}

function inbox(s: Setup, id = LEAD): any[] {
	const box = inboxDir(s.reg, id);
	try {
		return readdirSync(box)
			.sort()
			.map((n) => JSON.parse(readFileSync(join(box, n), "utf-8")));
	} catch {
		return [];
	}
}

const flag = (argv: string[], name: string) => argv[argv.indexOf(name) + 1];

describe("agent run", () => {
	it("starts the child in a background tab of the Rex session agents and prints name, block and report path", () => {
		const s = setup();
		const r = agent(s, ["run", "scout", "find the parser", "--cwd", s.work]);
		assert.equal(r.code, 0, r.err);
		const report = join(s.agents, LEAD_SHORT, "scout-1.md");
		assert.match(r.out, /scout-1/);
		assert.match(r.out, /Rex session agents, block 000001 \(rex block capture -b 000001 shows its screen\)/);
		assert.ok(r.out.includes(report), r.out);
		const [call] = runCalls(s);
		assert.deepEqual(call.slice(0, call.indexOf("--")), ["run", "-s", "agents", "--focus=false", "--label", "scout-1 (Lead session)", "-c", s.work, "--json"]);
		assert.ok(call.includes("_child"), "the tab runs the child wrapper");
		const record = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.json"), "utf-8"));
		assert.equal(record.block, "block:01a2-0000-000000000001");
		assert.equal(record.rexSession, "agents");
	});

	it("creates the Rex session agents when it is missing, once", () => {
		const s = setup();
		const env = { STUB_REX_NO_AGENTS: "1" };
		assert.equal(agent(s, ["run", "scout", "a"], env).code, 0);
		assert.equal(agent(s, ["run", "scout", "b"], env).code, 0);
		const creates = rexCalls(s).filter((c) => c[0] === "api");
		assert.deepEqual(creates, [["api", "call", "session.create", '{"label":"agents"}']]);
		assert.equal(runCalls(s).length, 4, "the first run fails, the retry and the second run start");
	});

	it("runs headless pi with the role's model, thinking, tools and prompt, and saves its final text as the report", () => {
		const s = setup();
		agent(s, ["run", "scout", "find the parser", "--cwd", s.work]);
		const job = runJob(s, runCalls(s)[0]);
		assert.equal(job.code, 0, job.err);
		const [pi] = piCalls(s);
		assert.equal(realpathSync(pi.cwd), realpathSync(s.work), "/var/tmp is a link on macOS");
		assert.ok(pi.argv.includes("-p"));
		assert.equal(flag(pi.argv, "--model"), "anthropic/claude-sonnet-5-5");
		assert.equal(flag(pi.argv, "--thinking"), "medium");
		assert.equal(flag(pi.argv, "--tools"), "read,bash,grep,find,codemode,python");
		assert.ok(pi.argv.includes("--no-skills"), "skills: false");
		assert.equal(readFileSync(flag(pi.argv, "--system-prompt"), "utf-8").trim(), "You are a scout. Report paths with line numbers.");
		assert.ok(pi.argv.includes("--session-id"));
		assert.deepEqual(pi.argv.slice(-2), ["--", "find the parser"], "the task is the prompt, safe from a leading dash");
		assert.equal(pi.parent, LEAD, "the child knows it is a subagent");
		assert.equal(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.md"), "utf-8"), "Found it in src/x.ts:12.\n");
	});

	it("keeps a task starting with @ from being read as a file argument", () => {
		const s = setup();
		agent(s, ["run", "scout", "@src/x.ts explain this file", "--cwd", s.work]);
		runJob(s, runCalls(s)[0]);
		const [pi] = piCalls(s);
		const prompts = pi.argv.slice(pi.argv.indexOf("--") + 1);
		assert.equal(prompts.length, 1);
		assert.ok(!prompts[0].startsWith("@"), prompts[0]);
		assert.ok(prompts[0].includes("@src/x.ts explain this file"), prompts[0]);
	});

	it("wakes the lead on exit with name, exit code, duration and report path, as a non-reply notice", () => {
		const s = setup();
		agent(s, ["run", "scout", "find the parser", "--cwd", s.work]);
		runJob(s, runCalls(s)[0]);
		const [msg] = inbox(s);
		assert.ok(msg, "one message in the lead's inbox");
		assert.equal(msg.reply, false, "a non-reply wakes an idle lead");
		assert.equal(msg.via, "agent");
		assert.equal(msg.to, LEAD);
		assert.match(msg.body, /scout-1 \(scout\) exited with code 0 after \d+s/);
		assert.ok(msg.body.includes(join(s.agents, LEAD_SHORT, "scout-1.md")));
		assert.match(msg.body, /Found it in src\/x\.ts:12\./, "a short report travels with the notice");
	});

	it("reports a crash with its exit code and log path", () => {
		const s = setup();
		agent(s, ["run", "scout", "find the parser", "--cwd", s.work]);
		const job = runJob(s, runCalls(s)[0], { STUB_PI_EXIT: "3" });
		assert.equal(job.code, 3, "the terminal ends with the child's code");
		const [msg] = inbox(s);
		assert.match(msg.body, /exited with code 3/);
		const log = join(s.agents, LEAD_SHORT, "scout-1.log");
		assert.ok(msg.body.includes(log));
		assert.match(readFileSync(log, "utf-8"), /stub pi log line/);
		assert.match(msg.body, /--- log tail ---\nstub pi log line/, "the tail leaves out pi's new-session warning");
	});

	it("gives each child its own sender, so the per-sender wake limit holds none back", () => {
		const s = setup();
		agent(s, ["run", "scout", "a", "--cwd", s.work]);
		agent(s, ["run", "scout", "b", "--cwd", s.work]);
		const calls = runCalls(s);
		assert.equal(flag(calls[1], "--label"), "scout-2 (Lead session)");
		for (const c of calls) runJob(s, c);
		const senders = inbox(s).map((m) => m.from.sessionId);
		assert.equal(senders.length, 2);
		assert.notEqual(senders[0], senders[1]);
	});

	it("appends a worker's role text to pi's own prompt and keeps its skills", () => {
		const s = setup();
		agent(s, ["run", "worker", "fix it", "--cwd", s.work, "--name", "fix-footer"]);
		runJob(s, runCalls(s)[0]);
		const [pi] = piCalls(s);
		assert.ok(!pi.argv.includes("--system-prompt"));
		assert.ok(!pi.argv.includes("--no-skills"));
		assert.equal(flag(pi.argv, "--tools"), "read,write,edit,bash,codemode");
		const appended = pi.argv.flatMap((a, i) => (a === "--append-system-prompt" ? [readFileSync(pi.argv[i + 1], "utf-8")] : []));
		assert.ok(appended.some((t) => t.trim() === "You are an implementation worker."));
		assert.ok(existsSync(join(s.agents, LEAD_SHORT, "fix-footer.md")));
	});

	it("lets --model and --thinking override the role file", () => {
		const s = setup();
		agent(s, ["run", "scout", "x", "--model", "openai-codex/gpt-6.2-sol", "--thinking", "low"]);
		runJob(s, runCalls(s)[0]);
		const [pi] = piCalls(s);
		assert.equal(flag(pi.argv, "--model"), "openai-codex/gpt-6.2-sol");
		assert.equal(flag(pi.argv, "--thinking"), "low");
	});

	it("refuses an unknown role and names the known ones", () => {
		const s = setup();
		const r = agent(s, ["run", "planner", "x"]);
		assert.equal(r.code, 2);
		assert.match(r.err, /planner/);
		assert.match(r.err, /reviewer, scout, worker/);
		assert.equal(runCalls(s).length, 0);
	});

	it("needs a calling pi session, and a subagent starts none", () => {
		const s = setup();
		const none = agent(s, ["run", "scout", "x"], { PI_SESSION_ID: "" });
		assert.equal(none.code, 2);
		assert.match(none.err, /PI_SESSION_ID/);
		const child = agent(s, ["run", "scout", "x"], { AGENT_PARENT: LEAD });
		assert.equal(child.code, 2);
		assert.match(child.err, /subagent/);
		assert.equal(runCalls(s).length, 0);
	});
});

describe("agent run, limits and failures", () => {
	it("refuses a fourth heavy child while three run, and still starts a scout", () => {
		const s = setup();
		for (const n of ["w1", "w2"]) assert.equal(agent(s, ["run", "worker", "x", "--name", n]).code, 0);
		assert.equal(agent(s, ["run", "reviewer", "x", "--name", "r1"]).code, 0);
		const fourth = agent(s, ["run", "worker", "x", "--name", "w3"]);
		assert.equal(fourth.code, 1);
		assert.match(fourth.err, /3 heavy children already run for this session \(w1, w2, r1\); at most 3/);
		assert.equal(agent(s, ["run", "scout", "x"]).code, 0);
		runJob(s, runCalls(s)[0]); // w1 exits
		assert.equal(agent(s, ["run", "worker", "x", "--name", "w3"]).code, 0, "an exited child frees its slot");
	});

	it("gives concurrent runs distinct names and records", async () => {
		const s = setup();
		const rs = await agentsAtOnce(s, Array.from({ length: 8 }, (_, i) => ["run", "scout", `task ${i}`]));
		for (const r of rs) assert.equal(r.code, 0, r.err);
		const names = runCalls(s).map((c) => flag(c, "--label"));
		assert.equal(new Set(names).size, 8, names.join(" "));
		const recs = readdirSync(join(s.agents, LEAD_SHORT)).filter((n) => /^scout-\d+\.json$/.test(n));
		assert.equal(recs.length, 8, recs.join(" "));
		const tasks = recs.map((n) => JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, n), "utf-8")).task).sort();
		assert.deepEqual(tasks, [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `task ${i}`));
	});

	it("starts at most three of several heavy children started at once", async () => {
		const s = setup();
		const rs = await agentsAtOnce(s, Array.from({ length: 8 }, (_, i) => ["run", "worker", `task ${i}`]));
		assert.equal(rs.filter((r) => r.code === 0).length, 3, rs.map((r) => r.err).join("\n"));
		assert.equal(rs.filter((r) => r.code === 1 && /at most 3 at once/.test(r.err)).length, 5);
		assert.equal(runCalls(s).length, 3);
	});

	it("refuses an explicit name taken by a concurrent run", async () => {
		const s = setup();
		const rs = await agentsAtOnce(s, Array.from({ length: 4 }, (_, i) => ["run", "scout", `task ${i}`, "--name", "look"]));
		assert.equal(rs.filter((r) => r.code === 0).length, 1, rs.map((r) => r.err).join("\n"));
		assert.equal(rs.filter((r) => /already has a child or alarm named look/.test(r.err)).length, 3);
		assert.equal(runCalls(s).length, 1);
	});

	it("takes over a lock left by a crashed call", () => {
		const s = setup();
		const lock = join(s.agents, LEAD_SHORT, ".lock");
		mkdirSync(lock, { recursive: true });
		const old = new Date(Date.now() - 60_000);
		utimesSync(lock, old, old);
		const t0 = Date.now();
		const r = agent(s, ["run", "worker", "x"]);
		assert.equal(r.code, 0, r.err);
		assert.ok(Date.now() - t0 < 5_000, "no wait for a stale lock");
		assert.ok(!existsSync(lock), "the lock is released");
	});

	it("refuses a name already used in this session", () => {
		const s = setup();
		agent(s, ["run", "scout", "x", "--name", "look"]);
		const again = agent(s, ["run", "scout", "y", "--name", "look"]);
		assert.equal(again.code, 1);
		assert.match(again.err, /already has a child or alarm named look/);
	});

	it("says so when Rex cannot start the tab, and the child does not count as running", () => {
		const s = setup();
		const r = agent(s, ["run", "worker", "x"], { STUB_REX_FAIL: "1" });
		assert.equal(r.code, 1);
		assert.match(r.err, /Not started: rex run failed \(exit 1\): no server/);
		assert.match(agent(s, ["ls"]).out, /worker-1\s+worker\s+exited -1/);
	});

	it("runs an interactive pi without -p and takes the report from its session", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"]);
		runJob(s, runCalls(s)[0], { STUB_PI_SESSIONS: s.sessions });
		const [pi] = piCalls(s);
		assert.ok(!pi.argv.includes("-p"));
		assert.equal(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.md"), "utf-8"), "Final report from the session file.\n");
		assert.match(inbox(s)[0].body, /Final report from the session file\./);
	});

	it("opens an interactive child in a background tab of the lead's Rex session when the lead runs in a Rex pane", () => {
		const s = setup();
		const r = agent(s, ["run", "scout", "look around", "--interactive", "--name", "demo"], { REX_BLOCK: "block:lead", REX_SESSION: "session:lead" });
		assert.equal(r.code, 0, r.err);
		const [call] = runCalls(s);
		assert.deepEqual(call.slice(0, 5), ["run", "-s", "session:lead", "--focus=false", "--label"]);
		assert.equal(flag(call, "--label"), "demo (Lead session)");
		assert.ok(call.includes("_child"), "the tab runs the wrapper itself, no attach");
		assert.match(r.out, /a background tab of this Rex session, block 000001/);
	});

	it("sends a headless child to the session agents from a Rex pane, and an interactive one outside Rex", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around"], { REX_BLOCK: "block:lead", REX_SESSION: "session:lead" });
		agent(s, ["run", "scout", "look around", "--interactive"]);
		assert.deepEqual(
			runCalls(s).map((c) => flag(c, "-s")),
			["agents", "agents"],
		);
	});

	it("wraps the child in a memory-capped systemd scope of its own when AGENT_SCOPE is on", () => {
		const s = setup();
		const r = agent(s, ["run", "worker", "x"], { AGENT_SCOPE: "on", AGENT_MEMORY_MAX: "3G" });
		assert.equal(r.code, 0, r.err);
		const { argv, cwd, env } = job(s, runCalls(s)[0]);
		const inner = argv.indexOf("--");
		assert.deepEqual(argv.slice(0, inner), [
			"systemd-run",
			"--user",
			"--scope",
			"--quiet",
			"--collect",
			"--expand-environment=no",
			"--slice=agents.slice",
			`--unit=agent-${LEAD_SHORT}-worker-1`,
			"-p",
			"MemoryMax=3G",
			"-p",
			"MemorySwapMax=2G",
			"-p",
			"OOMPolicy=continue",
		]);
		const record = join(s.agents, LEAD_SHORT, "worker-1.json");
		assert.deepEqual(argv.slice(inner + 1), [process.execPath, "--no-warnings", CLI, "_child", record]);
		// what the scope runs, run here without systemd-run: pi learns it is capped
		const inScope = spawnSync(argv[inner + 1], argv.slice(inner + 2), { cwd, env, encoding: "utf-8" });
		assert.equal(inScope.status, 0, inScope.stderr);
		assert.equal(piCalls(s)[0].capped, "1");
	});

	it("runs the child without a scope when AGENT_SCOPE is off", () => {
		const s = setup();
		agent(s, ["run", "worker", "x"]);
		const { argv, cwd, env } = job(s, runCalls(s)[0]);
		assert.equal(argv[0], process.execPath);
		spawnSync(argv[0], argv.slice(1), { cwd, env });
		assert.equal(piCalls(s)[0].capped, "");
	});
});

describe("agent run, the wrapper ended by a signal", () => {
	const codes = { SIGTERM: 143, SIGHUP: 129, SIGINT: 130 };
	for (const [sig, code] of Object.entries(codes) as [NodeJS.Signals, number][])
		it(`ends pi and still wakes the lead when the wrapper gets ${sig}, as on rex block close or a kill`, async () => {
			const s = setup();
			agent(s, ["run", "scout", "find the parser"]);
			const { argv, cwd, env } = job(s, runCalls(s)[0], { STUB_PI_SLEEP: "30000" });
			const wrapper = spawn(argv[0], argv.slice(1), { cwd, env, stdio: "ignore" });
			const closed = new Promise<{ code: number | null; signal: string | null }>((done) => wrapper.on("close", (c, sg) => done({ code: c, signal: sg })));
			try {
				await until(() => piCalls(s).length > 0, "pi to start");
				wrapper.kill(sig);
				const end = await closed;
				assert.deepEqual(end, { code, signal: null }, "the wrapper outlives the signal long enough to report, then ends with pi's code");
				const [msg] = inbox(s);
				assert.ok(msg, "a notice in the lead's inbox");
				assert.equal(msg.via, "agent");
				assert.equal(msg.reply, false);
				assert.match(msg.body, new RegExp(`^Subagent scout-1 \\(scout\\) was ended by ${sig} \\(code ${code}\\) after \\d+s\\.`));
				assert.match(agent(s, ["ls"]).out, new RegExp(`scout-1\\s+scout\\s+ended by ${sig}`));
			} finally {
				wrapper.kill("SIGKILL");
				for (const p of piCalls(s))
					try {
						process.kill(p.pid, "SIGKILL");
					} catch {
						// already gone
					}
			}
		});
});

describe("agent ls and read", () => {
	it("lists this session's children with state, exit code and report", () => {
		const s = setup();
		agent(s, ["run", "scout", "a"]);
		agent(s, ["run", "worker", "b"]);
		runJob(s, runCalls(s)[0], { STUB_PI_EXIT: "2" });
		const out = agent(s, ["ls"]).out;
		assert.match(out, /scout-1\s+scout\s+exited 2\s+\S+\s+000001\s+\S+scout-1\.md/);
		assert.match(out, /worker-1\s+worker\s+starting/);
		assert.equal(agent(s, ["ls"], { PI_SESSION_ID: "0002-bbbbbb" }).out.trim(), "No children or alarms for this session.");
	});

	it("reads a child's last turns from its session file", () => {
		const s = setup();
		agent(s, ["run", "scout", "a"]);
		runJob(s, runCalls(s)[0], { STUB_PI_SESSIONS: s.sessions });
		const r = agent(s, ["read", "scout-1"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /Child scout-1 \(scout\), exited 0/);
		assert.match(r.out, /Final report from the session file\./);
	});
});

describe("agent alarm", () => {
	it("starts a background job that messages the caller when due", () => {
		const s = setup();
		const r = agent(s, ["alarm", "1s", "look at the build"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /Alarm alarm-1 fires at \d\d:\d\d \(in 1s\): look at the build/);
		const [call] = runCalls(s);
		assert.equal(flag(call, "--label"), "alarm-1 (Lead session)");
		assert.equal(flag(call, "-s"), "agents");
		assert.ok(call.includes("--focus=false") && call.includes("_alarm"));
		assert.equal(runJob(s, call).code, 0);
		const [msg] = inbox(s);
		assert.equal(msg.reply, false);
		assert.equal(msg.via, "agent");
		assert.match(msg.body, /^Alarm alarm-1 \(set at \d\d:\d\d for 1s\): look at the build/);
		assert.match(agent(s, ["ls"]).out, /alarm-1\s+alarm\s+fired/);
	});

	it("refuses a duration it cannot read", () => {
		const s = setup();
		const r = agent(s, ["alarm", "soon"]);
		assert.equal(r.code, 2);
		assert.match(r.err, /90s, 10m or 1h30m/);
		assert.equal(runCalls(s).length, 0);
	});

	it("run --alarm checks on a child still running and stays quiet once it exited", () => {
		const s = setup();
		const r = agent(s, ["run", "worker", "x", "--alarm", "1s"]);
		assert.match(r.out, /Alarm alarm-1 fires at \d\d:\d\d if worker-1 still runs/);
		const [child, alarm] = runCalls(s);
		runJob(s, alarm);
		assert.match(inbox(s)[0].body, /check on worker-1\nworker-1 \(worker\) still runs/);

		const t = setup();
		agent(t, ["run", "worker", "x", "--alarm", "1s"]);
		const [c2, a2] = runCalls(t);
		runJob(t, c2);
		runJob(t, a2);
		assert.equal(inbox(t).length, 1, "only the exit notice");
		assert.ok(child);
	});
});

describe("agent msg and sessions", () => {
	it("delivers to another session's inbox as this session, waking it", () => {
		const s = setup();
		const r = agent(s, ["msg", "bbbbbb", "Are you on footer?"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /Sent to bbbbbb \("Other session"\), it is idle, so the message starts a turn there\./);
		const [msg] = inbox(s, "0002-bbbbbb");
		assert.equal(msg.from.sessionId, LEAD);
		assert.equal(msg.reply, false);
		assert.equal(msg.body, "Are you on footer?");
		assert.equal(msg.via, undefined, "a message, not an agent notice");
	});

	it("sends as a reply when that session's question is still owed an answer", () => {
		const s = setup();
		const file = join(s.root, "lead.jsonl");
		const q = { id: "q", from: { sessionId: "0002-bbbbbb", shortId: "bbbbbb", cwd: "/x", title: "Other" }, to: LEAD, body: "?", reply: false, sent: NOW };
		writeFileSync(file, `${JSON.stringify({ type: "custom_message", customType: "session-channel", details: q, timestamp: NOW })}\n`);
		agent(s, ["msg", "bbbbbb", "yes"], { PI_SESSION_FILE: file });
		assert.equal(inbox(s, "0002-bbbbbb")[0].reply, true);
	});

	it("messages an interactive child by its name, and says a headless one cannot be messaged", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"]);
		const child = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.json"), "utf-8"));
		writeRecord(s.reg, rec(child.sessionId, { title: "scout-1 at work" })); // the interactive pi registered itself
		const r = agent(s, ["msg", "scout-1", "also check the tests"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, new RegExp(`^Sent to scout-1, ${shortId(child.sessionId)} \\("scout-1 at work"\\), it is idle, so the message starts a turn there\\.`));
		const [msg] = inbox(s, child.sessionId);
		assert.equal(msg.from.sessionId, LEAD);
		assert.equal(msg.reply, false);
		assert.equal(msg.body, "also check the tests");

		agent(s, ["run", "scout", "headless"]);
		const early = agent(s, ["msg", "scout-2", "x"]);
		assert.equal(early.code, 1);
		assert.match(early.err, /scout-2 has not registered its session yet; try again in a few seconds/);
	});

	it("steers a message into a running headless child, which agent sessions lists only with --all", () => {
		const s = setup();
		agent(s, ["run", "worker", "long job"]);
		const child = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "worker-1.json"), "utf-8"));
		writeRecord(s.reg, rec(child.sessionId, { title: "worker-1 at work", state: "busy", childOf: LEAD })); // its pi -p registered child-only
		const r = agent(s, ["msg", "worker-1", "use the other parser"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /^Sent to worker-1, .*a headless child at work, so it reads the message before its next model call\./);
		assert.equal(inbox(s, child.sessionId)[0].body, "use the other parser");
		assert.doesNotMatch(agent(s, ["sessions"]).out, /worker-1 at work/);
		assert.match(agent(s, ["sessions", "--all"]).out, /worker-1 at work/);
	});

	it("counts an answer sent to a child by its name, so the next message to that idle child starts a turn", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"]);
		const child = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.json"), "utf-8"));
		writeRecord(s.reg, rec(child.sessionId, { title: "scout-1 at work" }));
		const q = {
			id: "q",
			from: { sessionId: child.sessionId, shortId: shortId(child.sessionId), cwd: s.work, title: "subagent scout-1" },
			to: LEAD,
			body: "Which file?",
			reply: false,
			sent: NOW,
		};
		const asked = { type: "custom_message", customType: "session-channel", details: q, timestamp: NOW };
		const answer = (command: string) => [
			{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: { command } }] } },
			{ type: "message", message: { role: "toolResult", toolCallId: "c1", content: [{ type: "text", text: "Sent" }] } },
		];
		const file = join(s.root, "lead.jsonl");
		const lead = (entries: object[]) => writeFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
		const replyOf = (body: string) => inbox(s, child.sessionId).find((m) => m.body === body)?.reply;

		lead([asked]);
		assert.equal(agent(s, ["msg", "scout-1", "src/x.ts"], { PI_SESSION_FILE: file }).code, 0);
		assert.equal(replyOf("src/x.ts"), true, "the answer to the child's question is a reply");

		lead([asked, ...answer('agent msg scout-1 "src/x.ts"')]);
		const next = agent(s, ["msg", "scout-1", "now also the tests"], { PI_SESSION_FILE: file });
		assert.equal(next.code, 0, next.err);
		assert.equal(replyOf("now also the tests"), false, "once answered, the child is owed nothing");
		assert.match(next.out, /it is idle, so the message starts a turn there/);
	});

	it("refuses an unknown session, and a fourth message within the window", () => {
		const s = setup();
		const none = agent(s, ["msg", "zzzzzz", "x"]);
		assert.equal(none.code, 1);
		assert.match(none.err, /Not sent/);
		for (let i = 0; i < 3; i++) assert.equal(agent(s, ["msg", "bbbbbb", `m${i}`]).code, 0);
		const fourth = agent(s, ["msg", "bbbbbb", "m3"]);
		assert.equal(fourth.code, 1);
		assert.match(fourth.err, /3 messages to bbbbbb within/);
	});

	it("sends from a shell without a pi session under one stable sender, so the limit holds", () => {
		const s = setup();
		const anon = { PI_SESSION_ID: "" };
		for (let i = 0; i < 3; i++) assert.equal(agent(s, ["msg", "bbbbbb", `m${i}`], anon).code, 0);
		const senders = new Set(inbox(s, "0002-bbbbbb").map((m) => m.from.sessionId));
		assert.equal(senders.size, 1, [...senders].join(" "));
		const fourth = agent(s, ["msg", "bbbbbb", "m3"], anon);
		assert.equal(fourth.code, 1);
		assert.match(fourth.err, /3 messages to bbbbbb within/);

	});

	it("lists live sessions on this machine", () => {
		const s = setup();
		const r = agent(s, ["sessions"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /bbbbbb/);
		assert.match(r.out, /Other session/);
	});
});

describe("agent usage", () => {
	it("prints the usage on --help and fails without a command", () => {
		const s = setup();
		const help = agent(s, ["--help"]);
		assert.equal(help.code, 0);
		for (const cmd of ["agent run", "agent ls", "agent alarm", "agent msg", "agent sessions", "agent read"]) assert.ok(help.out.includes(cmd), cmd);
		assert.equal(agent(s, []).code, 2);
		const sub = agent(s, ["run", "--help"]);
		assert.equal(sub.code, 0);
		assert.ok(sub.out.includes("agent run"));
	});
});

describe("idle close and restart", () => {
	const status = (s: Setup, records: object[]) => {
		const f = join(s.root, "status.json");
		writeFileSync(f, JSON.stringify({ records }));
		return f;
	};

	it("ends an interactive child whose pi rested past AGENT_IDLE_CLOSE and tells the lead how to restart it", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"], { AGENT_IDLE_CLOSE: "1s", AGENT_IDLE_CHECK: "1s" });
		const f = status(s, [{ state: "done", app: "pi", updated_at: "2026-12-01T10:00:00+01:00" }]);
		const r = runJob(s, runCalls(s)[0], { STUB_PI_SLEEP: "20000", AGENT_REX: s.env.AGENT_REX, STUB_REX_LOG: s.env.STUB_REX_LOG, STUB_REX_STATUS: f });
		assert.equal(r.code, 143);
		const [msg] = inbox(s);
		assert.match(msg.body, /^Subagent scout-1 \(scout\) was closed after 1s idle; agent msg scout-1 "<text>" restarts it on its session\./);
		const calls = rexCalls(s).filter((c) => c[0] === "block");
		assert.deepEqual(calls[0], ["block", "call", "-b", "block:01a2-0000-000000000001", "program_status"]);
	});

	it("closes an interactive child after one hour at rest unless AGENT_IDLE_CLOSE says otherwise", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"]);
		const record = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "scout-1.json"), "utf-8"));
		assert.equal(record.idleCloseMs, 3_600_000);
	});

	it("leaves an interactive child alone while its pi works", async () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"], { AGENT_IDLE_CLOSE: "1s", AGENT_IDLE_CHECK: "1s" });
		const f = status(s, [{ state: "working", app: "pi", updated_at: "2026-12-01T10:00:00+01:00" }]);
		const r = runJob(s, runCalls(s)[0], { STUB_PI_SLEEP: "2500", AGENT_REX: s.env.AGENT_REX, STUB_REX_LOG: s.env.STUB_REX_LOG, STUB_REX_STATUS: f });
		assert.equal(r.code, 0);
		assert.match(inbox(s)[0].body, /exited with code 0/);
	});

	it("restarts an ended child on its own session when messaged, with the text as its prompt", () => {
		const s = setup();
		agent(s, ["run", "worker", "fix the parser"]);
		runJob(s, runCalls(s)[0]);
		const r = agent(s, ["msg", "worker-1", "also fix the lexer"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /^Restarted worker-1 \(worker, headless\) on its session/);
		const calls = runCalls(s);
		assert.equal(calls.length, 2);
		runJob(s, calls[1]);
		const [first, second] = piCalls(s);
		assert.equal(flag(second.argv, "--session-id"), flag(first.argv, "--session-id"));
		assert.equal(second.argv.at(-1), "also fix the lexer");
		assert.deepEqual(second.argv.slice(0, -1), first.argv.slice(0, -1));
		assert.equal(inbox(s).length, 2, "each run reports on exit");
		const rec = JSON.parse(readFileSync(join(s.agents, LEAD_SHORT, "worker-1.json"), "utf-8"));
		assert.equal(rec.restarts, 1);
	});

	it("restarts an idle-closed interactive child interactively, on its session, with the text as its first message", () => {
		const s = setup();
		agent(s, ["run", "scout", "look around", "--interactive"], { AGENT_IDLE_CLOSE: "1s", AGENT_IDLE_CHECK: "1s" });
		const f = status(s, [{ state: "done", app: "pi", updated_at: "2026-12-01T10:00:00+01:00" }]);
		const env = { STUB_PI_SLEEP: "20000", AGENT_REX: s.env.AGENT_REX, STUB_REX_LOG: s.env.STUB_REX_LOG, STUB_REX_STATUS: f };
		assert.equal(runJob(s, runCalls(s)[0], env).code, 143);
		const r = agent(s, ["msg", "scout-1", "now look closer"]);
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /^Restarted scout-1 \(scout, interactive\) on its session/);
		const calls = runCalls(s);
		assert.equal(calls.length, 2);
		assert.deepEqual(calls[1].slice(0, calls[1].indexOf("--")), calls[0].slice(0, calls[0].indexOf("--")), "the same Rex session and tab label");
		runJob(s, calls[1], { AGENT_REX: s.env.AGENT_REX, STUB_REX_LOG: s.env.STUB_REX_LOG });
		const [first, second] = piCalls(s);
		assert.equal(flag(second.argv, "--session-id"), flag(first.argv, "--session-id"));
		assert.ok(!second.argv.includes("-p"), "still interactive");
		assert.equal(second.argv.at(-1), "now look closer");
	});

	it("counts a restart against the heavy-children limit", () => {
		const s = setup();
		agent(s, ["run", "worker", "a"]);
		runJob(s, runCalls(s)[0]);
		for (const t of ["b", "c", "d"]) agent(s, ["run", "worker", t]);
		const r = agent(s, ["msg", "worker-1", "more"]);
		assert.equal(r.code, 1);
		assert.match(r.err, /Not restarted: 3 heavy children already run/);
	});
});

describe("agent ls --all, read and watch from a plain shell", () => {
	const OTHER = "01a26527-e11c-7278-9db2-a8a1f1cccccc";
	const shell = { PI_SESSION_ID: "" };

	function twoLeads() {
		const s = setup();
		agent(s, ["run", "scout", "first task\nsecond line"]);
		runJob(s, runCalls(s)[0], { STUB_PI_SESSIONS: s.sessions });
		agent(s, ["run", "worker", "other lead's task"], { PI_SESSION_ID: OTHER });
		return s;
	}

	it("lists every lead's children, running first, with lead and task", () => {
		const s = twoLeads();
		const text = agent(s, ["ls", "--all"]);
		assert.equal(text.code, 0, text.err);
		const lines = text.out.trim().split("\n");
		assert.match(lines[0], /^cccccc\/worker-1\s+worker\s+(starting|running)/);
		assert.match(lines[1], new RegExp(`^${LEAD_SHORT}/scout-1\\s+scout\\s+exited 0`));
		const json = JSON.parse(agent(s, ["ls", "--all", "--json"]).out);
		assert.deepEqual(
			json.map((r: any) => [r.id, r.role, r.state, r.task]),
			[
				["cccccc/worker-1", "worker", "starting", "other lead's task"],
				[`${LEAD_SHORT}/scout-1`, "scout", "exited", "first task"],
			],
		);
		assert.equal(agent(s, ["ls"], shell).out, text.out, "a shell without PI_SESSION_ID lists all");
		assert.match(agent(s, ["ls", "--session", "cccccc"]).out, /^worker-1\s+worker/);
		const done = json.find((r: any) => r.state === "exited");
		assert.equal(typeof done.endedMs, "number", "the picker filters ended children by endedMs");
		assert.ok(Math.abs(Date.now() - done.endedMs) < 60_000);
		assert.equal(json.find((r: any) => r.state !== "exited").endedMs, undefined);
		const ids = (argv: string[]) => JSON.parse(agent(s, argv).out).map((r: any) => r.id);
		assert.deepEqual(ids(["ls", "--json"]), [`${LEAD_SHORT}/scout-1`], "--json in a lead stays on its own children");
		assert.deepEqual(ids(["ls", "--session", "cccccc", "--json"]), ["cccccc/worker-1"]);
		assert.deepEqual(ids(["ls", "--session", OTHER, "--json"]), ["cccccc/worker-1"]);
	});

	it("resolves a bare name machine-wide, a lead/name explicitly, and says how when nothing matches", () => {
		const s = twoLeads();
		const bare = agent(s, ["read", "scout-1"], shell);
		assert.equal(bare.code, 0, bare.err);
		assert.match(bare.out, /Final report from the session file\./);
		assert.match(agent(s, ["read", `${LEAD_SHORT}/scout-1`], shell).out, /Child scout-1 \(scout\), exited 0/);
		const missing = agent(s, ["read", "cccccc/scout-1"], shell);
		assert.equal(missing.code, 1);
		assert.match(missing.err, /No child cccccc\/scout-1 on this machine; agent ls --all lists the children on this machine; <lead short id>\/<name> or --session <lead id> picks one\./);
		const none = agent(s, ["watch", "nobody"], shell);
		assert.equal(none.code, 1);
		assert.match(none.err, /No child named nobody on this machine/);
	});

	it("watch prints the header, the last turns and the exit line of an ended child", () => {
		const s = twoLeads();
		const r = agent(s, ["watch", "scout-1"], shell);
		assert.equal(r.code, 0, r.err);
		const out = r.out.split("\n");
		assert.match(out[0], new RegExp(`^${LEAD_SHORT}/scout-1 \\(scout\\), exited 0, `));
		assert.equal(out[1], "Task: first task");
		assert.match(r.out, /assistant: Final report from the session file\./);
		assert.match(r.out, /\nscout-1 exited 0 after .*; report .*scout-1\.md\n/);
	});

	it("watch follows a running child's session file until it exits", async () => {
		const s = setup();
		agent(s, ["run", "scout", "look"]);
		const path = join(s.agents, LEAD_SHORT, "scout-1.json");
		const child = JSON.parse(readFileSync(path, "utf-8"));
		writeFileSync(path, JSON.stringify({ ...child, pid: process.pid, started: new Date().toISOString() }));
		const dir = join(s.sessions, "--stub--");
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `2026-12-14T10-00-00-000Z_${child.sessionId}.jsonl`);
		const line = (o: object) => `${JSON.stringify(o)}\n`;
		writeFileSync(file, line({ type: "session", id: child.sessionId }) + line({ type: "message", id: "e1", parentId: null, message: { role: "user", content: "look" } }));
		const watching = agentsAtOnce({ ...s, env: { ...s.env, AGENT_WATCH_POLL: "50" } }, [["watch", "scout-1"]]);
		await new Promise((r) => setTimeout(r, 400));
		appendFileSync(
			file,
			line({ type: "message", id: "e2", parentId: "e1", message: { role: "assistant", content: [{ type: "toolCall", name: "bash", arguments: { command: "ls src" } }] } }) +
				line({ type: "message", id: "e3", parentId: "e2", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "a.ts\nb.ts" }] } }) +
				line({ type: "message", id: "e4", parentId: "e3", message: { role: "assistant", content: [{ type: "text", text: "Two files." }] } }),
		);
		await new Promise((r) => setTimeout(r, 400));
		writeFileSync(path, JSON.stringify({ ...child, pid: process.pid, started: child.created, ended: new Date().toISOString(), exitCode: 0 }));
		const [r] = await watching;
		assert.equal(r.code, 0, r.err);
		assert.match(r.out, /user: look/);
		assert.match(r.out, /\n {2}> bash: ls src\n {4}a\.ts b\.ts\nassistant: Two files\.\n/);
		assert.match(r.out, /\nscout-1 exited 0 after /);
	});
});
