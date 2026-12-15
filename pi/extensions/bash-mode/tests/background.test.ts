import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import bashMode from "../index.ts";
import { makeHost, runBash, textOf, waitFor } from "./host.ts";

let hosts: ReturnType<typeof makeHost>[] = [];
beforeAll(() => {
	process.env.PI_BASH_MODE_LOG_DIR = mkdtempSync(join(tmpdir(), "bash-mode-logs-"));
});
afterEach(async () => {
	for (const h of hosts) await h.fire("session_shutdown", { reason: "quit" });
	hosts = [];
});

async function modeHost(opts: Parameters<typeof makeHost>[0] = {}) {
	const host = makeHost({ flag: true, ...opts });
	hosts.push(host);
	bashMode(host.pi as any);
	await host.fire("session_start", { reason: "startup" });
	return host;
}

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe("a command that outlives its timeout", () => {
	it("returns early with pid and log, then reports its exit in a message that starts a turn", async () => {
		const host = await modeHost();
		const started = Date.now();
		const result = await runBash(host, { command: "echo started; sleep 3; echo done", timeout: 1 });
		const text = textOf(result);
		expect(Date.now() - started).toBeLessThan(2500);
		expect(text).toContain("started");
		expect(text).not.toContain("done");
		const pid = Number(text.match(/pid (\d+)/)?.[1]);
		const log = text.match(/log (\/\S+\.log)/)?.[1];
		expect(pid).toBeGreaterThan(0);
		expect(log && existsSync(log)).toBe(true);
		expect(host.sent).toHaveLength(0);

		const sent = await waitFor(() => host.sent[0], 8000);
		expect(sent.options).toMatchObject({ triggerTurn: true, deliverAs: "followUp" });
		expect(sent.message.content).toMatch(/exit code 0/);
		expect(sent.message.content).toContain("done");
		expect(sent.message.content).toContain(log);
		expect(sent.message.content).toContain("sleep 3");
		expect(readFileSync(log!, "utf8")).toBe("started\ndone\n");
		expect(alive(pid)).toBe(false);
	});

	it("reports a non-zero exit code", async () => {
		const host = await modeHost();
		await runBash(host, { command: "sleep 2; echo boom; exit 3", timeout: 1 });
		const sent = await waitFor(() => host.sent[0], 8000);
		expect(sent.message.content).toMatch(/exit code 3/);
		expect(sent.message.content).toContain("boom");
	});

	it("is killed with its process group when the session shuts down, and sends nothing", async () => {
		const host = await modeHost();
		const marker = join(host.cwd, "child.pid");
		const result = await runBash(host, { command: `sleep 30 & echo $! > ${marker}; wait`, timeout: 1 });
		const pid = Number(textOf(result).match(/pid (\d+)/)?.[1]);
		const grandchild = Number(readFileSync(marker, "utf8"));
		expect(alive(pid) && alive(grandchild)).toBe(true);
		await host.fire("session_shutdown", { reason: "new" });
		await waitFor(() => !alive(pid) && !alive(grandchild), 5000);
		await new Promise((r) => setTimeout(r, 300));
		expect(host.sent).toHaveLength(0);
	});
});

describe("a command that ends within its timeout", () => {
	it("returns its output and exit status directly, with no message and no log left behind", async () => {
		const host = await modeHost();
		const ok = await runBash(host, { command: "echo hello" });
		expect(textOf(ok)).toBe("hello\n");
		expect(ok.isError).toBeFalsy();
		const bad = await runBash(host, { command: "echo oops; exit 2" });
		expect(textOf(bad)).toContain("oops");
		expect(textOf(bad)).toMatch(/exited with code 2/);
		expect(bad.isError).toBe(true);
		expect(host.sent).toHaveLength(0);
	});

	it("is killed when the call is aborted", async () => {
		const host = await modeHost();
		const ac = new AbortController();
		const marker = join(host.cwd, "aborted.pid");
		const call = runBash(host, { command: `echo $$ > ${marker}; sleep 30` }, ac.signal);
		const pid = await waitFor(() => (existsSync(marker) ? Number(readFileSync(marker, "utf8")) : undefined));
		ac.abort();
		await expect(call).rejects.toThrow(/aborted/);
		await waitFor(() => !alive(pid), 5000);
	});
});

describe("headless pi (no UI)", () => {
	it("holds the settle while a job runs, then continues with its report as a custom message", async () => {
		const host = await modeHost({ hasUI: false });
		await runBash(host, { command: "sleep 2; echo late", timeout: 1 });
		const started = Date.now();
		const result = await host.fire("agent_before_settle", { entries: [], continue: false });
		expect(Date.now() - started).toBeGreaterThan(500);
		expect(result.continue).toBe(true);
		expect(result.entries).toHaveLength(1);
		expect(result.entries[0]).toMatchObject({ type: "custom_message", customType: "bash-mode-job" });
		expect(result.entries[0].content).toContain("late");
		expect(host.sent).toHaveLength(0);
		expect(await host.fire("agent_before_settle", { entries: [], continue: false })).toBeUndefined();
	});
});
