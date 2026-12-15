import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import bashMode from "../index.ts";
import { startCommand } from "../src/shell.ts";
import { makeHost, runBash, sleep, textOf } from "./host.ts";

const SESSION_VARS = ["PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"];
const savedEnv = Object.fromEntries([...SESSION_VARS, "PATH"].map((k) => [k, process.env[k]]));

let hosts: ReturnType<typeof makeHost>[] = [];
beforeAll(() => {
	process.env.PI_BASH_MODE_LOG_DIR = mkdtempSync(join(tmpdir(), "bash-mode-logs-"));
});
afterEach(async () => {
	for (const h of hosts) await h.fire("session_shutdown", { reason: "quit" });
	hosts = [];
	for (const [k, v] of Object.entries(savedEnv)) {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	}
});

async function modeHost() {
	const host = makeHost({ flag: true, inMemory: true });
	hosts.push(host);
	bashMode(host.pi as any);
	await host.fire("session_start", { reason: "startup" });
	return host;
}

/** What a parent pi (the one that started this pi as a child) leaves in the environment. */
function inheritParentSession() {
	process.env.PI_SESSION_ID = "parent-session-id";
	process.env.PI_SESSION_FILE = "/parent/session.jsonl";
	process.env.PI_PROVIDER = "parent-provider";
	process.env.PI_MODEL = "parent-model";
	process.env.PI_REASONING_LEVEL = "xhigh";
}

const PRINT_VARS = `printf '%s|' "$PI_SESSION_ID" "$PI_SESSION_FILE" "$PI_PROVIDER" "$PI_MODEL" "$PI_REASONING_LEVEL"`;

describe("the environment of a command in the bash mode", () => {
	it("carries this session's id, file, model and thinking level in place of the parent's", async () => {
		inheritParentSession();
		const host = await modeHost();
		Object.assign(host.ctx, { model: { provider: "anthropic", id: "claude-test" }, thinkingLevel: "medium" });
		host.ctx.sessionManager.getSessionFile = () => "/sessions/this.jsonl";
		const result = await runBash(host, { command: PRINT_VARS });
		expect(textOf(result)).toBe("test-session-id|/sessions/this.jsonl|anthropic|claude-test|medium|");
	});

	it("drops the parent's values the session has none for", async () => {
		inheritParentSession();
		const host = await modeHost();
		const result = await runBash(host, { command: PRINT_VARS });
		expect(textOf(result)).toBe("test-session-id|||||");
	});

	it("falls back to the extension's context when the tool call's context lacks the session", async () => {
		inheritParentSession();
		const host = await modeHost();
		Object.assign(host.ctx, { model: { provider: "anthropic", id: "claude-test" }, thinkingLevel: "low" });
		const result = await host.tool("bash").execute("call-1", { command: PRINT_VARS }, undefined, undefined, { cwd: host.cwd });
		expect(textOf(result)).toBe("test-session-id||anthropic|claude-test|low|");
	});

	it("has pi's bin folder on PATH", async () => {
		process.env.PATH = "/usr/bin:/bin";
		const host = await modeHost();
		const result = await runBash(host, { command: `printf '%s' "$PATH"` });
		expect(textOf(result).split(":")).toContain(join(getAgentDir(), "bin"));
	});
});

describe("the OOM score of a command", () => {
	const linux = process.platform === "linux";
	const SCORES = "cat /proc/self/oom_score_adj; sh -c 'cat /proc/self/oom_score_adj'";

	it.skipIf(!linux)("is raised in the bash mode, children included, so the OOM killer takes it before pi", async () => {
		const host = await modeHost();
		const result = await runBash(host, { command: SCORES });
		expect(textOf(result).trim().split("\n")).toEqual(["900", "900"]);
	});

	it.skipIf(!linux)("is raised in normal pi too", async () => {
		const host = makeHost({ normal: true });
		hosts.push(host);
		bashMode(host.pi as any);
		await host.fire("session_start", { reason: "startup" });
		const result = await runBash(host, { command: SCORES });
		expect(textOf(result).trim().split("\n")).toEqual(["900", "900"]);
	});
});

/** Collects the unhandled rejections `body` leaves behind; one of them would end pi. */
async function unhandledDuring(body: () => Promise<void>): Promise<unknown[]> {
	const seen: unknown[] = [];
	const onRejection = (reason: unknown) => seen.push(reason);
	process.on("unhandledRejection", onRejection);
	try {
		await body();
		await sleep(200);
	} finally {
		process.off("unhandledRejection", onRejection);
	}
	return seen;
}

describe("a command that cannot start", () => {
	it("fails as a tool error naming a working directory that does not exist, and leaves no rejection behind", async () => {
		const host = await modeHost();
		const gone = mkdtempSync(join(tmpdir(), "bash-mode-gone-"));
		rmSync(gone, { recursive: true });
		const unhandled = await unhandledDuring(async () => {
			const call = host.tool("bash").execute("call-1", { command: "echo hi" }, undefined, undefined, { ...host.ctx, cwd: gone });
			await expect(call).rejects.toThrow(`Working directory does not exist: ${gone}`);
		});
		expect(unhandled).toEqual([]);
	});

	it("throws from startCommand when the shell fails to spawn, and leaves no rejection behind", async () => {
		const dir = mkdtempSync(join(tmpdir(), "bash-mode-spawn-"));
		const unhandled = await unhandledDuring(async () => {
			expect(() => startCommand("echo hi", dir, join(dir, "out.log"), { shell: join(dir, "no-such-shell"), args: ["-c"] }, process.env)).toThrow(
				/Could not start/,
			);
		});
		expect(unhandled).toEqual([]);
	});
});
