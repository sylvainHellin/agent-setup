import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import bashMode from "../index.ts";
import { makeHost, runBash, textOf, waitFor } from "./host.ts";

let logDir: string;
let hosts: ReturnType<typeof makeHost>[] = [];
beforeAll(() => {
	logDir = mkdtempSync(join(tmpdir(), "bash-mode-logs-"));
	process.env.PI_BASH_MODE_LOG_DIR = logDir;
});
afterEach(async () => {
	for (const h of hosts) await h.fire("session_shutdown", { reason: "quit" });
	hosts = [];
});

async function modeHost() {
	const host = makeHost({ flag: true });
	hosts.push(host);
	bashMode(host.pi as any);
	await host.fire("session_start", { reason: "startup" });
	return host;
}

const seq = Array.from({ length: 20000 }, (_, i) => `${i + 1}`).join("\n") + "\n";

describe("the output cap", () => {
	it("keeps about 2 KB of head and 6 KB of tail around a marker naming the full log", async () => {
		const host = await modeHost();
		const text = textOf(await runBash(host, { command: "seq 1 20000" }));
		expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
		expect(text.startsWith("1\n2\n3\n")).toBe(true);
		expect(text.endsWith("19999\n20000\n")).toBe(true);
		const marker = text.match(/\[… (\d+) lines, .* cut from the middle \(bash mode, 8 KB cap\); full output: (\S+)\]/);
		expect(marker).not.toBeNull();
		expect(Number(marker![1])).toBeGreaterThan(15000);
		expect(readFileSync(marker![2], "utf8")).toBe(seq);
	});

	it("caps the partial output of a backgrounded command and the tail in its exit message", async () => {
		const host = await modeHost();
		const text = textOf(await runBash(host, { command: "seq 1 20000; sleep 2; seq 1 20000", timeout: 1 }));
		expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192 + 400);
		expect(text).toMatch(/cut from the middle/);
		expect(text).toMatch(/pid \d+/);
		const sent = await waitFor(() => host.sent[0], 8000);
		expect(Buffer.byteLength(sent.message.content)).toBeLessThanOrEqual(8192 + 400);
		expect(sent.message.content.trimEnd().endsWith("20000")).toBe(true);
	});

	it("keeps no log for a short command that ended in time", async () => {
		const host = await modeHost();
		const before = existsSync(logDir) ? readdirSync(logDir, { recursive: true }).filter((f) => String(f).endsWith(".log")).length : 0;
		await runBash(host, { command: "echo short" });
		const after = readdirSync(logDir, { recursive: true }).filter((f) => String(f).endsWith(".log")).length;
		expect(after).toBe(before);
	});
});
