/**
 * Status records in a lead's pane (src/child-status.ts): one OSC 7501 record per child, and the lead's root
 * record held at working while it rests with children still running.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { asksUser, ChildStatusPane, childStatuses, osc, paneTakesStatus } from "../src/child-status.ts";
import { shortId } from "../src/registry.ts";

const LEAD = "01a26527-e11c-7278-9db2-a8a1f1a90ba6";
const b64 = (s: string) => Buffer.from(s).toString("base64");

function home(children: object[]): string {
	const root = mkdtempSync(join(tmpdir(), "child-status-"));
	const dir = join(root, shortId(LEAD));
	mkdirSync(dir);
	for (const c of children as any[]) writeFileSync(join(dir, `${c.name}.json`), JSON.stringify(c));
	return root;
}

const child = (name: string, over: object = {}) => ({
	kind: "child",
	name,
	role: "worker",
	leadId: LEAD,
	task: "Fix the parser\nthen the lexer",
	created: new Date().toISOString(),
	pid: process.pid,
	...over,
});

function writeChild(root: string, c: object) {
	writeFileSync(join(root, shortId(LEAD), `${(c as any).name}.json`), JSON.stringify(c));
}

describe("child status records", () => {
	it("formats a record with base64 title and msg", () => {
		assert.equal(
			osc({ state: "working", id: "agent/x", app: "pi-agent", title: "x (scout)", msg: "look" }),
			`\x1b]7501;state=working:id=agent/x:app=pi-agent:title=${b64("x (scout)")}:msg=${b64("look")}\x1b\\`,
		);
	});

	it("turns on in a Rex pane outside tmux or with PI_PROGRAM_STATUS=1, never with 0", () => {
		assert.equal(paneTakesStatus({ REX_BLOCK: "b" }), true);
		assert.equal(paneTakesStatus({ REX_BLOCK: "b", TMUX: "/t" }), false);
		assert.equal(paneTakesStatus({ PI_PROGRAM_STATUS: "1", TMUX: "/t" }), true);
		assert.equal(paneTakesStatus({ PI_PROGRAM_STATUS: "0", REX_BLOCK: "b" }), false);
		assert.equal(paneTakesStatus({}), false);
	});

	it("spots a question or decision label for the user", () => {
		for (const l of ["## Question for you", "**Decision for you:**", "question for you:", "### **Question for you**"]) assert.equal(asksUser(`text\n${l}\nmore`), true, l);
		assert.equal(asksUser("I have a question for you about the parser."), false);
	});

	it("reads working, done and error children of this lead only", () => {
		const root = home([
			child("w1"),
			child("w2", { ended: new Date().toISOString(), exitCode: 0, started: new Date(Date.now() - 65_000).toISOString() }),
			child("w3", { ended: new Date().toISOString(), exitCode: 1 }),
			child("w4", { ended: new Date().toISOString(), exitCode: 143, signal: "SIGTERM", idleClosed: true }),
			child("other", { leadId: "someone-else" }),
			{ kind: "alarm", name: "alarm-1", leadId: LEAD },
		]);
		assert.deepEqual(childStatuses(root, LEAD), [
			{ name: "w1", role: "worker", state: "working", msg: "Fix the parser" },
			{ name: "w2", role: "worker", state: "done", msg: "exited 0 after 1m5s" },
			{ name: "w3", role: "worker", state: "error", msg: "exited 1 after 0s" },
			{ name: "w4", role: "worker", state: "done", msg: "closed when idle" },
		]);
	});

	it("writes each change once, waits on running children after a settled run, then reports done and clears", () => {
		const root = home([child("w1"), child("s1", { role: "scout" })]);
		const out: string[] = [];
		const pane = new ChildStatusPane((s) => out.push(s), root, LEAD, () => "Parser work");
		pane.tick();
		pane.tick();
		assert.deepEqual(out, [
			osc({ state: "working", id: "agent/s1", app: "pi-agent", title: "s1 (scout)", msg: "Fix the parser" }),
			osc({ state: "working", id: "agent/w1", app: "pi-agent", title: "w1 (worker)", msg: "Fix the parser" }),
		]);
		out.length = 0;

		pane.settled(false, { text: "Started both.\n**Question for you:** which parser?", error: false });
		assert.deepEqual(out, [], "a question for the user leaves pi's own done in place");
		pane.settled(true, { text: "Started both.", error: false });
		assert.deepEqual(out, [], "an aborted run is left alone");
		pane.settled(false, { text: "Started both.", error: false });
		assert.deepEqual(out, [osc({ state: "working", app: "pi", msg: "waiting on s1, w1" })]);
		out.length = 0;

		writeChild(root, child("s1", { role: "scout", ended: new Date().toISOString(), exitCode: 0 }));
		pane.tick();
		assert.deepEqual(out, [
			osc({ state: "idle", id: "agent/s1", app: "pi-agent", title: "s1 (scout)", msg: "exited 0 after 0s" }),
			osc({ state: "working", app: "pi", msg: "waiting on w1" }),
		]);
		out.length = 0;

		writeChild(root, child("w1", { ended: new Date().toISOString(), exitCode: 2 }));
		pane.tick();
		assert.deepEqual(out, [
			osc({ state: "idle", id: "agent/w1", app: "pi-agent", title: "w1 (worker)", msg: "exited 2 after 0s" }),
			osc({ state: "done", app: "pi", msg: "Parser work" }),
		]);
		out.length = 0;

		writeChild(root, child("w1"));
		pane.tick();
		assert.deepEqual(out, [osc({ state: "working", id: "agent/w1", app: "pi-agent", title: "w1 (worker)", msg: "Fix the parser" })], "a restarted child works again; the lead is not waiting");
		out.length = 0;

		pane.clear();
		assert.deepEqual(out, [osc({ state: "clear", id: "agent/s1" }), osc({ state: "clear", id: "agent/w1" })]);
	});

	it("writes an ended or lost child as idle, since Rex shows a tab's done or error record over its working dots", () => {
		const root = home([
			child("ok", { ended: new Date().toISOString(), exitCode: 0 }),
			child("bad", { ended: new Date().toISOString(), exitCode: 1 }),
			child("gone", { pid: 2 ** 22 + 12345 }),
		]);
		const out: string[] = [];
		new ChildStatusPane((s) => out.push(s), root, LEAD, () => "x").tick();
		assert.deepEqual(out, [
			osc({ state: "idle", id: "agent/bad", app: "pi-agent", title: "bad (worker)", msg: "exited 1 after 0s" }),
			osc({ state: "idle", id: "agent/gone", app: "pi-agent", title: "gone (worker)", msg: "lost: its process is gone without an exit record" }),
			osc({ state: "idle", id: "agent/ok", app: "pi-agent", title: "ok (worker)", msg: "exited 0 after 0s" }),
		]);
	});

	it("stops waiting once the lead runs again", () => {
		const root = home([child("w1")]);
		const out: string[] = [];
		const pane = new ChildStatusPane((s) => out.push(s), root, LEAD, () => "x");
		pane.settled(false, { text: "ok", error: false });
		pane.runStarted();
		out.length = 0;
		writeChild(root, child("w1", { ended: new Date().toISOString(), exitCode: 0 }));
		pane.tick();
		assert.equal(out.filter((s) => s.includes("app=pi:")).length, 0, "pi's own reports own the root record again");
	});
});
