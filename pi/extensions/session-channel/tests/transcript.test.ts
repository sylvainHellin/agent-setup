import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CUSTOM_TYPE } from "../src/message.ts";
import { compactCall, condense } from "../src/transcript.ts";

let n = 0;
let parent: string | null = null;
function entry(e: Record<string, unknown>, branchFrom?: string | null): Record<string, unknown> {
	const id = `e${++n}`;
	const out = { id, parentId: branchFrom === undefined ? parent : branchFrom, timestamp: "2026-11-30T10:00:00.000Z", ...e };
	parent = id;
	return out;
}
const user = (text: string) => entry({ type: "message", message: { role: "user", content: [{ type: "text", text }] } });
const assistant = (...content: unknown[]) => entry({ type: "message", message: { role: "assistant", content } });
const toolResult = (text: string) => entry({ type: "message", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text }] } });
const jsonl = (entries: unknown[]) => [{ type: "session", version: 3, id: "s", cwd: "/x" }, ...entries].map((e) => JSON.stringify(e)).join("\n");

function reset() {
	n = 0;
	parent = null;
}

describe("condense", () => {
	it("keeps user and assistant text and compact tool calls, drops thinking, tool output and system messages", () => {
		reset();
		const file = jsonl([
			entry({ type: "message", message: { role: "system", content: "", sections: { preamble: "SYSTEM PROMPT" } } }),
			user("Fix the footer"),
			assistant({ type: "thinking", thinking: "SECRET THOUGHTS" }, { type: "text", text: "Looking." }, { type: "toolCall", id: "c1", name: "bash", arguments: { command: "rg -n footer" } }),
			toolResult("TOOL OUTPUT"),
			assistant({ type: "toolCall", id: "c2", name: "edit", arguments: { path: "footer/index.ts", edits: [] } }),
			toolResult("ok"),
			assistant({ type: "text", text: "Done." }),
		]);
		const out = condense(file, 3);
		assert.match(out, /user: Fix the footer/);
		assert.match(out, /assistant: Looking\./);
		assert.match(out, /  > bash: rg -n footer/);
		assert.match(out, /  > edit: footer\/index.ts/);
		assert.match(out, /Done\./);
		for (const hidden of ["SECRET", "TOOL OUTPUT", "SYSTEM PROMPT"]) assert.equal(out.includes(hidden), false, hidden);
	});

	it("returns only the last N turns, oldest first", () => {
		reset();
		const file = jsonl([user("one"), assistant({ type: "text", text: "a1" }), user("two"), assistant({ type: "text", text: "a2" }), user("three"), assistant({ type: "text", text: "a3" })]);
		const out = condense(file, 2);
		assert.equal(out.includes("one"), false);
		assert.ok(out.indexOf("two") < out.indexOf("three"));
		assert.equal(out.match(/--- turn/g)?.length, 2);
	});

	it("follows the active branch only", () => {
		reset();
		const root = user("start");
		const left = assistant({ type: "text", text: "ABANDONED" });
		const right = entry({ type: "message", message: { role: "assistant", content: [{ type: "text", text: "kept" }] } }, root.id as string);
		const out = condense(jsonl([root, left, right]), 3);
		assert.match(out, /kept/);
		assert.equal(out.includes("ABANDONED"), false);
	});

	it("shows peer messages as turns and tolerates a half-written last line", () => {
		reset();
		const entries = [user("hi"), assistant({ type: "text", text: "hello" })];
		entries.push(entry({ type: "custom_message", customType: CUSTOM_TYPE, content: "framed", details: { from: { shortId: "abc123" }, body: "Are you on footer?" } }));
		entries.push(assistant({ type: "text", text: "yes" }));
		const file = `${jsonl(entries)}\n{"type":"mess`;
		const out = condense(file, 1);
		assert.match(out, /peer: \[from session abc123\] Are you on footer\?/);
		assert.match(out, /assistant: yes/);
	});

	it("clips long text and drops older turns past the character cap", () => {
		reset();
		const big = "x".repeat(5000);
		const file = jsonl([user("old"), assistant({ type: "text", text: big }), user("new"), assistant({ type: "text", text: big })]);
		const out = condense(file, 2, 2500);
		assert.equal(out.includes("old"), false);
		assert.match(out, /\[…\]/);
		assert.ok(out.length <= 2500);
	});

	it("says so when there is nothing yet", () => {
		assert.equal(condense(jsonl([]), 3), "(no turns yet)");
	});
});

describe("compactCall", () => {
	it("shows the main argument on one line, capped", () => {
		assert.equal(compactCall("read", { path: "/a/b.ts", offset: 3 }), "read: /a/b.ts");
		assert.equal(compactCall("bash", { command: "a\n  b" }), "bash: a b");
		assert.equal(compactCall("sessions", { action: "send", id: "abc123", message: "hi" }), "sessions: send abc123");
		assert.ok(compactCall("bash", { command: "y".repeat(500) }).length <= 120);
		assert.equal(compactCall("x", {}), "x: {}");
	});
});
