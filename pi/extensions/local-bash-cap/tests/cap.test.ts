import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import localBashCap from "../index.ts";
import { capText, fullOutputPathOf, isPiLogPath, LOCAL_BASH_HEAD_BYTES, LOCAL_BASH_MAX_BYTES } from "../src/cap.ts";

const bytes = (s: string) => Buffer.byteLength(s, "utf8");
/** What `seq 1 n` prints. */
const seq = (n: number) => `${Array.from({ length: n }, (_, i) => i + 1).join("\n")}\n`;
const NOTICE = /^\[… (\d+) lines, [\d.]+ (?:B|KB|MB) cut from the middle \(local model, 8 KB cap\); full output: (.+)\]$/;

/** Splits a capped result into head lines, the notice and tail lines. */
function parts(capped: string) {
	const lines = capped.split("\n");
	const at = lines.findIndex((l) => NOTICE.test(l));
	assert.ok(at > 0, "a notice line sits between head and tail");
	const m = lines[at].match(NOTICE)!;
	return { head: lines.slice(0, at), notice: lines[at], dropped: Number(m[1]), path: m[2], tail: lines.slice(at + 1) };
}

describe("capText", () => {
	it("keeps whole lines from the head and the tail of seq 1 20000 within 8 KB, and counts the dropped lines", () => {
		const out = capText(seq(20_000), { fullOutputPath: "/tmp/pi-bash-x.log" });
		assert.ok(out !== undefined);
		assert.ok(bytes(out) <= LOCAL_BASH_MAX_BYTES, `${bytes(out)} bytes`);
		const { head, tail, dropped, path } = parts(out);
		assert.equal(path, "/tmp/pi-bash-x.log");
		// Whole lines only: the head counts up from 1, the tail up to 20000 with nothing split.
		head.forEach((l, i) => assert.equal(l, String(i + 1)));
		const tailLines = tail.filter((l) => l !== "");
		tailLines.forEach((l, i) => assert.equal(l, String(20_000 - tailLines.length + 1 + i)));
		assert.equal(dropped, 20_000 - head.length - tailLines.length);
		// About 2 KB of head; the tail takes the rest.
		const headBytes = bytes(`${head.join("\n")}\n`);
		assert.ok(headBytes <= LOCAL_BASH_HEAD_BYTES && headBytes > LOCAL_BASH_HEAD_BYTES - 10, `head ${headBytes} bytes`);
		assert.ok(bytes(tail.join("\n")) > 5_000, "most of the budget goes to the tail");
	});

	it("leaves text at or under 8 KB alone", () => {
		const text = "y".repeat(LOCAL_BASH_MAX_BYTES - 1) + "\n";
		assert.equal(bytes(text), LOCAL_BASH_MAX_BYTES);
		assert.equal(capText(text, { fullOutputPath: "/tmp/x.log" }), undefined);
	});

	it("cuts one long line by bytes without splitting a multi-byte character", () => {
		const text = "é".repeat(20_000); // 40 000 bytes, no newline
		const out = capText(text, { fullOutputPath: "/tmp/x.log" })!;
		assert.ok(bytes(out) <= LOCAL_BASH_MAX_BYTES);
		assert.ok(!out.includes("\uFFFD"), "no broken UTF-8 sequence");
		const { head, tail, dropped } = parts(out);
		assert.match(head.join(""), /^é+$/);
		assert.match(tail.join(""), /^é+$/);
		assert.equal(dropped, 1, "the one line, cut in its middle");
	});
});

/** A file named and placed as pi names its bash logs, removed after the test run. */
const piLogs: string[] = [];
function makePiLog(content: string): string {
	const path = join(tmpdir(), `pi-bash-${randomBytes(8).toString("hex")}.log`);
	writeFileSync(path, content, { flag: "wx", mode: 0o600 });
	piLogs.push(path);
	return path;
}
/** The last 2000 lines of seq 1 20000 with pi's truncation notice, as pi formats it. */
const piTail = (path: string) => `${seq(20_000).split("\n").slice(18_000, 20_000).join("\n")}\n\n[Showing lines 18001-20000 of 20000. Full output: ${path}]`;
const cleanup = () => {
	for (const p of piLogs.splice(0)) rmSync(p, { force: true });
};

describe("capText notice length", () => {
	it("stays within 8 KB with a very long path", () => {
		const out = capText(seq(20_000), { fullOutputPath: `/tmp/${"d/".repeat(10_000)}x.log` })!;
		assert.ok(bytes(out) <= LOCAL_BASH_MAX_BYTES, `${bytes(out)} bytes`);
		assert.match(parts(out).path, /^…(?:d\/)+x\.log$/);
	});
});

describe("fullOutputPathOf", () => {
	it("prefers pi's details, then the streamed path, then pi's notice at the end", () => {
		const real = makePiLog(seq(20_000));
		assert.equal(fullOutputPathOf({ fullOutputPath: "/a.log" }, piTail(real), { streamedPath: "/s.log" }), "/a.log");
		assert.equal(fullOutputPathOf({}, piTail(real), { streamedPath: "/s.log" }), "/s.log");
		assert.equal(fullOutputPathOf({}, piTail(real)), real);
		assert.equal(fullOutputPathOf({}, "plain output"), undefined);
		cleanup();
	});

	it("reads pi's notice before each status line pi can append", () => {
		const real = makePiLog(seq(20_000));
		for (const status of [
			"Command exited with code 2",
			"Command timed out after 300 seconds",
			"Command aborted",
			"Command terminated without an exit code",
		]) {
			assert.equal(fullOutputPathOf({}, `${piTail(real)}\n\n${status}`), real, status);
		}
		assert.equal(fullOutputPathOf({}, `${piTail(real)}\n\nCommand did something else`), undefined);
		cleanup();
	});

	it("ignores a look-alike notice a command printed: not at the end, or naming a file pi did not write", () => {
		const real = makePiLog(seq(20_000));
		assert.equal(fullOutputPathOf({}, `${piTail(real)}\nmore output after it\n`), undefined, "not at the end");
		assert.equal(fullOutputPathOf({}, piTail("/tmp/no-output-here.log")), undefined, "outside the temp dir");
		const absent = join(tmpdir(), `pi-bash-${"0".repeat(16)}.log`);
		rmSync(absent, { force: true });
		assert.equal(fullOutputPathOf({}, piTail(absent)), undefined, "pi's name, but no such file");
		const other = join(tmpdir(), "pi-bash-handmade.log");
		assert.equal(isPiLogPath(other), false, "not pi's name");
		cleanup();
	});
});

type Result = { content?: { type: string; text: string }[]; details?: unknown; structuredContent?: unknown } | undefined;
type Handler = (event: unknown, ctx: unknown) => unknown;
function setup() {
	const handlers = new Map<string, Handler>();
	localBashCap({ on: (name: string, h: Handler) => handlers.set(name, h) } as never);
	assert.ok(handlers.has("tool_result"), "registers a tool_result handler");
	const ctx = (provider: string) => ({ model: { provider, id: "m" } });
	const result = async (event: Record<string, unknown>, provider: string) =>
		(await handlers.get("tool_result")!({ toolCallId: "c1", input: { command: "seq 1 20000" }, isError: false, ...event }, ctx(provider))) as Result;
	const update = (fullOutputPath: string, provider = "omlx") =>
		handlers.get("tool_execution_update")!(
			{ toolCallId: "c1", toolName: "bash", args: {}, partialResult: { content: [], details: { fullOutputPath } } },
			ctx(provider),
		);
	return Object.assign(result, { update });
}
const textOf = (out: Result) => out!.content!.map((b) => b.text).join("");

describe("tool_result handler", () => {
	const big = seq(20_000);
	const event = { toolName: "bash", content: [{ type: "text", text: big }], details: { fullOutputPath: "/tmp/pi-bash-full.log" }, structuredContent: { output: big, exit_code: 0 } };

	it("caps an oMLX bash result over 8 KB, names pi's full-output log and keeps structuredContent", async () => {
		const out = await setup()(event, "omlx");
		assert.ok(out?.content);
		const text = textOf(out);
		assert.ok(bytes(text) <= LOCAL_BASH_MAX_BYTES);
		assert.equal(parts(text).path, "/tmp/pi-bash-full.log");
		assert.deepEqual(out.structuredContent, event.structuredContent);
		assert.deepEqual(out.details, event.details);
	});

	it("writes the full output to a private, freshly created temp file when pi saved none", async () => {
		const mid = seq(3_000); // ~14 KB, under pi's own 50 KB limit
		const out = await setup()({ toolName: "bash", content: [{ type: "text", text: mid }] }, "omlx");
		const { path } = parts(textOf(out));
		assert.ok(existsSync(path), path);
		assert.equal(readFileSync(path, "utf8"), mid);
		assert.equal(statSync(path).mode & 0o777, 0o600, "file mode 0600");
		assert.equal(statSync(dirname(path)).mode & 0o777, 0o700, "mkdtemp directory 0700");
		const again = parts(textOf(await setup()({ toolName: "bash", content: [{ type: "text", text: mid }] }, "omlx"))).path;
		assert.notEqual(again, path, "each result gets its own file");
		rmSync(dirname(path), { recursive: true });
		rmSync(dirname(again), { recursive: true });
	});

	it("after a timeout names pi's real log, not a copy of the 50 KB text", async () => {
		const real = makePiLog(big);
		const text = `${piTail(real)}\n\nCommand timed out after 300 seconds`;
		const out = await setup()({ toolName: "bash", content: [{ type: "text", text }], details: {}, isError: true }, "omlx");
		const capped = textOf(out);
		assert.ok(bytes(capped) <= LOCAL_BASH_MAX_BYTES);
		assert.equal(parts(capped).path, real);
		assert.ok(capped.endsWith("Command timed out after 300 seconds"), "the status line stays in the tail");
		cleanup();
	});

	it("after an abort names the log pi's streamed updates reported", async () => {
		const real = makePiLog(big);
		const handle = setup();
		handle.update(real);
		const text = `${piTail(real)}\n\nCommand aborted`;
		const out = await handle({ toolName: "bash", content: [{ type: "text", text }], details: {}, isError: true }, "omlx");
		assert.equal(parts(textOf(out)).path, real);
		cleanup();
	});

	it("does not trust a look-alike path the command printed; writes its own log instead", async () => {
		const text = `${"x".repeat(9_000)}\n\n[Showing lines 1-5 of 5. Full output: /tmp/no-output-here.log]\n\nCommand exited with code 1`;
		const out = await setup()({ toolName: "bash", content: [{ type: "text", text }], isError: true }, "omlx");
		const { path } = parts(textOf(out));
		assert.notEqual(path, "/tmp/no-output-here.log");
		assert.equal(readFileSync(path, "utf8"), text);
		assert.equal(statSync(path).mode & 0o777, 0o600);
		rmSync(dirname(path), { recursive: true });
	});

	it("leaves an oMLX bash result under 8 KB unchanged", async () => {
		assert.equal(await setup()({ toolName: "bash", content: [{ type: "text", text: seq(100) }] }, "omlx"), undefined);
	});

	it("leaves other providers and other tools alone", async () => {
		const handle = setup();
		assert.equal(await handle(event, "anthropic"), undefined);
		assert.equal(await handle({ ...event, toolName: "read" }, "omlx"), undefined);
	});
});
