import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
	clearEnded,
	ENDED_KEEP_MS,
	endRecord,
	inboxDir,
	isAlive,
	listEnded,
	listLive,
	resolve,
	type SessionRecord,
	shortId,
	stateDir,
	writeRecord,
} from "../src/registry.ts";

const fresh = () => mkdtempSync(join(tmpdir(), "session-channel-test-"));

function rec(id: string, over: Partial<SessionRecord> = {}): SessionRecord {
	return {
		sessionId: id,
		shortId: shortId(id),
		pid: 100,
		host: "box",
		cwd: "/tmp/x",
		title: "t",
		started: "2026-11-30T10:00:00.000Z",
		lastActivity: "2026-11-30T10:00:00.000Z",
		state: "idle",
		...over,
	};
}

describe("shortId", () => {
	it("takes the random tail of a UUIDv7, not its timestamp head", () => {
		assert.equal(shortId("01a22bfa-5d7a-7694-a12b-95adb07237a1"), "7237a1");
		assert.notEqual(shortId("01a22bfa-5d7a-7694-a12b-95adb07237a1"), shortId("01a22bfa-5d89-7694-a12b-95ae61df586b"));
	});
});

describe("stateDir", () => {
	it("prefers the override, then pi's agent dir", () => {
		assert.equal(stateDir({ PI_SESSION_CHANNEL_DIR: "/x" }), "/x");
		assert.equal(stateDir({ PI_CODING_AGENT_DIR: "/a" }), "/a/session-channel");
	});
});

describe("listLive", () => {
	it("returns live records of this host, newest first, and moves dead ones to ended", () => {
		const dir = fresh();
		writeRecord(dir, rec("aaaaaa-111111", { pid: 1, lastActivity: "2026-11-30T10:00:00.000Z" }));
		writeRecord(dir, rec("bbbbbb-222222", { pid: 2, lastActivity: "2026-11-30T11:00:00.000Z" }));
		writeRecord(dir, rec("cccccc-333333", { pid: 3 }));
		writeRecord(dir, rec("dddddd-444444", { pid: 1, host: "other" }));
		writeFileSync(join(dir, "live", "junk.json"), "{not json");
		const alive = (pid: number) => pid !== 3;
		const got = listLive(dir, { host: "box", alive });
		assert.deepEqual(
			got.map((r) => r.shortId),
			["222222", "111111"],
		);
		assert.equal(existsSync(join(dir, "live", "cccccc-333333.json")), false);
		const ended = listEnded(dir, { host: "box", now: new Date("2026-11-30T12:00:00.000Z") });
		assert.deepEqual(
			ended.map((r) => r.shortId),
			["333333"],
		);
	});

	it("isAlive knows this process and rejects nonsense pids", () => {
		assert.equal(isAlive(process.pid), true);
		assert.equal(isAlive(0), false);
		assert.equal(isAlive(-5), false);
	});
});

describe("listEnded", () => {
	it("drops records and inboxes older than the keep window", () => {
		const dir = fresh();
		const old = rec("eeeeee-555555");
		endRecord(dir, old, new Date("2026-11-28T10:00:00.000Z"));
		mkdirSync(inboxDir(dir, old.sessionId), { recursive: true });
		const recent = rec("ffffff-666666");
		endRecord(dir, recent, new Date("2026-11-30T09:00:00.000Z"));
		const now = new Date(Date.parse("2026-11-28T10:00:00.000Z") + ENDED_KEEP_MS + 1000);
		const got = listEnded(dir, { host: "box", now });
		assert.deepEqual(
			got.map((r) => r.shortId),
			["666666"],
		);
		assert.equal(existsSync(inboxDir(dir, old.sessionId)), false);
		assert.equal(got[0].state, "idle");
		assert.ok(got[0].ended);
	});

	it("clearEnded forgets a session that came back", () => {
		const dir = fresh();
		const r = rec("gggggg-777777");
		writeRecord(dir, r);
		endRecord(dir, r, new Date());
		assert.equal(existsSync(join(dir, "live", `${r.sessionId}.json`)), false);
		clearEnded(dir, r.sessionId);
		assert.equal(listEnded(dir, { host: "box" }).length, 0);
	});
});

describe("resolve", () => {
	const recs = [rec("01a2-abc123"), rec("01a2-abd999"), rec("01a3-fff000")];
	it("matches a short id exactly", () => {
		assert.equal((resolve(recs, "ABC123") as SessionRecord).sessionId, "01a2-abc123");
	});
	it("matches a unique fragment of the full id", () => {
		assert.equal((resolve(recs, "01a3") as SessionRecord).sessionId, "01a3-fff000");
	});
	it("explains an ambiguous or unknown id", () => {
		assert.match(resolve(recs, "01a2") as string, /ambiguous: abc123, abd999/);
		assert.match(resolve(recs, "zzz") as string, /No session matches/);
		assert.match(resolve(recs, " ") as string, /No session id/);
	});
});
