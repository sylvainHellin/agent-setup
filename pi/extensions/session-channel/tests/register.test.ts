/**
 * Who registers in the session-channel registry: interactive sessions, an `--interactive` `agent run`
 * child included (`agent msg <child>` reaches it there), whatever their system prompt says; print runs never,
 * except a headless `agent run` child, which registers as child-only and takes messages only as steers.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import sessionChannel from "../index.ts";

const SESSION = "01a1e2a0-8fd9-773a-b68d-1dbf09aa4cce";
const MENTIONS_SUBAGENTS = '<active_agent name="worker"/>\n<sub_agent_context>\nYou are operating as a sub-agent.\n</sub_agent_context>';

type Handler = (event: unknown, ctx: unknown) => unknown;
let dir: string;
const saved = { dir: process.env.PI_SESSION_CHANNEL_DIR, parent: process.env.AGENT_PARENT };
let shutdown: (() => Promise<unknown>) | undefined;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "session-channel-register-"));
	process.env.PI_SESSION_CHANNEL_DIR = dir;
	delete process.env.AGENT_PARENT;
	sent = [];
	idle = true;
});
afterEach(async () => {
	await shutdown?.();
	shutdown = undefined;
	for (const [k, v] of [
		["PI_SESSION_CHANNEL_DIR", saved.dir],
		["AGENT_PARENT", saved.parent],
	] as const) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

let sent: { message: any; how: any }[] = [];
let idle = true;

async function startSession(mode: string, systemPrompt: string): Promise<(name: string, event?: unknown) => Promise<void>> {
	const handlers = new Map<string, Handler[]>();
	const pi = {
		on: (name: string, h: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), h]),
		registerTool() {},
		registerCommand() {},
		sendMessage: (message: unknown, how: unknown) => sent.push({ message, how }),
		getSessionName: () => undefined,
	};
	sessionChannel(pi as never);
	const ctx = {
		mode,
		cwd: tmpdir(),
		ui: { notify() {} },
		isIdle: () => idle,
		getSystemPrompt: () => systemPrompt,
		sessionManager: { getSessionId: () => SESSION, getSessionName: () => undefined, getBranch: () => [] },
	};
	const fire = async (name: string, event: unknown) => {
		for (const h of handlers.get(name) ?? []) await h(event, ctx);
	};
	shutdown = () => fire("session_shutdown", {});
	await fire("session_start", { reason: "startup" });
	await fire("before_agent_start", { systemPrompt });
	return (name, event = {}) => fire(name, event);
}

const registered = () => existsSync(join(dir, "live", `${SESSION}.json`));

test("an interactive session registers whatever its prompt says about subagents", async () => {
	await startSession("tui", MENTIONS_SUBAGENTS);
	assert.equal(registered(), true);
});

test("an interactive agent CLI child registers, so agent msg reaches it", async () => {
	process.env.AGENT_PARENT = "01a2711c-eb04";
	await startSession("tui", "You are a coding agent.\n<agent_cli_context>\nYou are the subagent worker-1.\n</agent_cli_context>");
	assert.equal(registered(), true);
});

test("a print run never registers", async () => {
	await startSession("print", "You are a coding agent.");
	assert.equal(registered(), false);
});

const record = () => JSON.parse(readFileSync(join(dir, "live", `${SESSION}.json`), "utf-8"));

function postToChild(body: string): string {
	const box = join(dir, "inbox", SESSION);
	mkdirSync(box, { recursive: true });
	const from = { sessionId: "01a2711c-eb04-lead", shortId: "d-lead", cwd: "/x", title: "Lead" };
	writeFileSync(join(box, "0001.json"), JSON.stringify({ id: "m1", from, to: SESSION, body, reply: false, sent: new Date().toISOString() }));
	return box;
}

test("a headless agent CLI child registers as child-only, so agent msg can steer it", async () => {
	process.env.AGENT_PARENT = "01a2711c-eb04-lead";
	await startSession("print", "You are a coding agent.");
	assert.equal(registered(), true);
	assert.equal(record().childOf, "01a2711c-eb04-lead");
});

test("a headless child steers a message into its run and never starts a turn", async () => {
	process.env.AGENT_PARENT = "01a2711c-eb04-lead";
	const fire = await startSession("print", "You are a coding agent.");
	const box = postToChild("use the other parser");
	idle = false;
	await fire("agent_start");
	assert.equal(sent.length, 1);
	assert.deepEqual(sent[0].how, { deliverAs: "steer", triggerTurn: false });
	assert.match(sent[0].message.content, /use the other parser/);
	assert.deepEqual(readdirSync(box), []);
});

test("a headless child at rest leaves its messages in the inbox for a restart", async () => {
	process.env.AGENT_PARENT = "01a2711c-eb04-lead";
	const fire = await startSession("print", "You are a coding agent.");
	const box = postToChild("one more thing");
	await fire("agent_settled");
	await fire("agent_start"); // a pi that is idle at agent_start: nothing to steer into
	assert.equal(sent.length, 0);
	assert.deepEqual(readdirSync(box), ["0001.json"]);
});
