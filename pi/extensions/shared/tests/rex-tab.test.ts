import assert from "node:assert/strict";
import { test } from "node:test";
import { closeOwnTab, normLabel, openTab, orgOf, pickSession, runsPi, tabLabel } from "../rex-tab.ts";

const S = (label: string, n: number) => ({ session_id: `session:${n}`, label });
const sessions = [S("Work", 1), S("side projects", 2), S("research", 3)];

test("a session label compares case-insensitively, with - and _ as spaces", () => {
	assert.equal(normLabel("Side-Projects"), "side projects");
	assert.equal(normLabel("  side__projects "), "side projects");
	assert.equal(normLabel("RESEARCH"), "research");
});

test("the org is the folder under ~/code or ~/Documents", () => {
	assert.equal(orgOf("/home/s/code/side-projects/tidemark/src", "/home/s"), "side-projects");
	assert.equal(orgOf("/home/s/Documents/Work/Box", "/home/s"), "Work");
	assert.equal(orgOf("/home/s/code/research", "/home/s"), "research");
	assert.equal(orgOf("/home/s/notes", "/home/s"), undefined);
	assert.equal(orgOf("/home/s/code", "/home/s"), undefined);
	assert.equal(orgOf("/tmp/code/x", "/home/s"), undefined);
});

test("the session matching the cwd's org wins", () => {
	assert.equal(pickSession(sessions, [], "side-projects")?.label, "side projects");
	assert.equal(pickSession(sessions, [], "work")?.label, "Work");
});

test("without a match, the first session of the most recently connected app client", () => {
	const clients = [
		{ info: { kind: "app" }, connected_at: "2026-12-13T10:55:22+01:00", session_ids: ["session:1"] },
		{ info: { kind: "app" }, connected_at: "2026-12-14T09:00:00+01:00", session_ids: ["session:9", "session:3", "session:2"] },
		{ info: { kind: "cli" }, connected_at: "2026-12-14T15:00:00+01:00", session_ids: ["session:2"] },
		{ connected_at: "2026-12-14T16:00:00+01:00" },
	];
	assert.equal(pickSession(sessions, clients, "consulting")?.label, "research");
	assert.equal(pickSession(sessions, clients, undefined)?.label, "research");
});

test("without a match or an app client, the first session; none at all gives undefined", () => {
	assert.equal(pickSession(sessions, [], "consulting")?.label, "Work");
	assert.equal(pickSession([], [], "research"), undefined);
});

test("a tab label names the task and where it came from", () => {
	assert.equal(tabLabel("tidemark", "review"), "tidemark (review)");
	assert.equal(tabLabel("  ", "branch"), "pi (branch)");
});

type Call = string[];
function fakeRex(replies: Record<string, string | Error>) {
	const calls: Call[] = [];
	const run = async (args: string[]) => {
		calls.push(args);
		const key = Object.keys(replies).find((k) => args.join(" ").includes(k));
		const reply = key === undefined ? "" : replies[key];
		if (reply instanceof Error) throw reply;
		return reply;
	};
	return { calls, run };
}

test("openTab opens a labelled background tab on the host, in the chosen session, and returns its ids", async () => {
	const { calls, run } = fakeRex({ "window new": JSON.stringify({ window_id: "window:w", block_ids: ["block:b"] }) });
	const tab = await openTab({ host: "laptop", session: "session:2", label: "x (review)", argv: ["pi", "--fork", "f"], run });
	assert.deepEqual(tab, { window: "window:w", block: "block:b" });
	assert.deepEqual(calls[0], [
		"-S", "laptop", "window", "new", "-s", "session:2", "x (review)",
		"--focus=false", "--json", "--", "pi", "--fork", "f",
	]);
});

test("openTab without a host or session acts on this pane's session; focus and cwd are passed when given", async () => {
	const { calls, run } = fakeRex({ "window new": JSON.stringify({ window_id: "window:w", block_ids: ["block:b"] }) });
	await openTab({ label: "y (branch)", argv: ["pi"], cwd: "/w", focus: true, run });
	assert.deepEqual(calls[0], ["window", "new", "y (branch)", "--focus=true", "-c", "/w", "--json", "--", "pi"]);
});

test("runsPi is true once the tab's foreground program is pi", async () => {
	let n = 0;
	const run = async () =>
		JSON.stringify(n++ < 2 ? { foreground: { argv0: "sh" } } : { child: { argv0: "sh" }, foreground: { argv0: "pi", name: "node" } });
	assert.equal(await runsPi({ host: "laptop", session: "session:2", block: "block:b", waitMs: 5000, pollMs: 1, run }), true);
});

test("runsPi is false when the tab's program exits or the time runs out", async () => {
	const gone = async () => JSON.stringify({ last_exit: { code: 1 }, child: null, foreground: null });
	assert.equal(await runsPi({ block: "block:b", waitMs: 5000, pollMs: 1, run: gone }), false);
	const slow = async () => JSON.stringify({ foreground: { argv0: "sh" } });
	assert.equal(await runsPi({ block: "block:b", waitMs: 20, pollMs: 5, run: slow }), false);
});

test("closeOwnTab closes the window holding REX_BLOCK, and does nothing outside Rex", async () => {
	const { calls, run } = fakeRex({ "block inspect": JSON.stringify({ session_id: "session:s", block: { window_id: "window:own" } }) });
	assert.equal(await closeOwnTab({ REX_BLOCK: "block:me" }, run), true);
	assert.deepEqual(calls, [
		["block", "inspect", "block:me", "--json"],
		["window", "close", "-s", "session:s", "window:own"],
	]);
	const none = fakeRex({});
	assert.equal(await closeOwnTab({}, none.run), false);
	assert.deepEqual(none.calls, []);
});
