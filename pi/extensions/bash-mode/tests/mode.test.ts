import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bashMode from "../index.ts";
import { makeHost, runBash, textOf } from "./host.ts";

const SYSTEM_MD = readFileSync(new URL("../../../SYSTEM.md", import.meta.url), "utf8");
let hosts: ReturnType<typeof makeHost>[] = [];
beforeAll(() => {
	process.env.PI_BASH_MODE_LOG_DIR = mkdtempSync(join(tmpdir(), "bash-mode-logs-"));
});
afterEach(async () => {
	for (const h of hosts) await h.fire("session_shutdown", { reason: "quit" });
	hosts = [];
});

async function start(opts: Parameters<typeof makeHost>[0] = {}) {
	const host = makeHost(opts);
	hosts.push(host);
	bashMode(host.pi as any);
	await host.fire("session_start", { reason: "startup" });
	return host;
}

const promptOf = async (host: ReturnType<typeof makeHost>) =>
	(await host.fire("before_agent_start", { systemPrompt: `${SYSTEM_MD}\n# Skills\n...`, prompt: "hi" }))?.systemPrompt;

describe("in the bash mode", () => {
	// hide_declarations stays active: its prepareLoadout is what keeps smart_compact, prune and itself out of the
	// provider payload, so the model sees only bash and read.
	it("leaves only bash and read declared, with smart_compact, prune and the hide-declarations gate kept hidden", async () => {
		const host = await start({ flag: true });
		expect(host.activeTools().sort()).toEqual(["bash", "hide_declarations", "prune", "read", "smart_compact"]);
	});

	it("keeps the tool set when another extension adds a tool back before a turn", async () => {
		const host = await start({ flag: true });
		host.pi.setActiveTools([...host.activeTools(), "codemode"]);
		await promptOf(host);
		expect(host.activeTools()).not.toContain("codemode");
	});

	it("replaces SYSTEM.md's tool bullets with the CLI block and keeps the rest", async () => {
		const host = await start({ flag: true });
		const prompt: string = await promptOf(host);
		expect(prompt).not.toMatch(/read instead of cat/);
		expect(prompt).not.toMatch(/`codemode` runs/);
		expect(prompt).not.toMatch(/Use the `python` tool/);
		for (const cli of ["edt <path>", "wr <path>", "py ", "rg", "fd", "web ", "doc ", "rex run -s agents", "agent run"]) expect(prompt).toContain(cli);
		expect(prompt).toContain("Make independent tool calls in parallel");
		expect(prompt).toContain("Inspect PI_* environment variables");
		expect(prompt).toContain(SYSTEM_MD.split("\n")[0]);
		expect(prompt).toContain("# Skills");
		expect(prompt.indexOf("edt <path>")).toBeLessThan(prompt.indexOf("Inspect PI_*"));
	});

	it("still adds its block when SYSTEM.md's bullets are not found", async () => {
		const host = await start({ flag: true });
		const r = await host.fire("before_agent_start", { systemPrompt: "Some other prompt.", prompt: "hi" });
		expect(r.systemPrompt).toContain("edt <path>");
		expect(r.systemPrompt).toContain("Some other prompt.");
	});

	it("records itself and the normal tool set in the session so a resume or fork restores both", async () => {
		const host = await start({ flag: true });
		expect(host.appended).toContainEqual({ customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } });
	});

	it("comes back on resume without the flag", async () => {
		const entries = [{ type: "custom", customType: "bash-mode-state", data: { enabled: true } }];
		const host = await start({ flag: false, entries });
		expect(host.activeTools().sort()).toEqual(["bash", "hide_declarations", "prune", "read", "smart_compact"]);
		expect(host.appended).toHaveLength(0);
	});

	it("describes the 120 s default and the backgrounding in the bash tool", async () => {
		const host = await start({ flag: true });
		const tool = host.tool("bash");
		expect(tool.description).toMatch(/120 s/);
		expect(tool.description).toMatch(/background/);
		expect(tool.parameters.properties.timeout.description).toMatch(/default 120/);
	});
});

const NORMAL = [
	"read", "bash", "edit", "write", "codemode", "python", "sessions", "hide_declarations", "smart_compact", "prune",
];
const MODE_SET = ["read", "bash", "hide_declarations", "smart_compact", "prune"];
const sorted = (a: string[]) => [...a].sort();

describe("leaving the mode", () => {
	it("/bash-mode toggles it off and on again, recording each change", async () => {
		const host = await start({ flag: true });
		await host.command("bash-mode");
		expect(sorted(host.activeTools())).toEqual(sorted(NORMAL));
		expect(host.appended.at(-1)).toEqual({ customType: "bash-mode-state", data: { enabled: false } });
		expect(await promptOf(host)).toBeUndefined();
		await host.command("bash-mode");
		expect(sorted(host.activeTools())).toEqual(sorted(MODE_SET));
		expect(host.appended.at(-1)?.data.enabled).toBe(true);
	});

	// On resume pi restores the transcript's loadout (the mode set) before session_start, so the normal set has to
	// come from the state entry written when the mode began.
	it("after a resume, /bash-mode off brings back the normal tool set saved when the mode began", async () => {
		const entries = [{ type: "custom", customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } }];
		const host = await start({ flag: false, entries, active: MODE_SET });
		await host.command("bash-mode", "off");
		expect(sorted(host.activeTools())).toEqual(sorted(NORMAL));
	});

	// `/bash-mode off` and a quit before the next turn leave no system message, so the transcript still declares the
	// mode set and pi restores it on resume (seen with a headless resume).
	it("a resume after the mode was turned off brings back the normal set the transcript may still lack", async () => {
		const entries = [
			{ type: "custom", customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } },
			{ type: "custom", customType: "bash-mode-state", data: { enabled: false } },
		];
		const host = await start({ flag: false, entries, active: [...MODE_SET, "python", "sessions"] });
		expect(sorted(host.activeTools())).toEqual(sorted(NORMAL));
		expect(host.appended).toHaveLength(0);
	});

	it("falls back to every registered tool when the state entry holds no tool list", async () => {
		const entries = [{ type: "custom", customType: "bash-mode-state", data: { enabled: true } }];
		const host = await start({ flag: false, entries, active: MODE_SET });
		await host.command("bash-mode", "off");
		expect(sorted(host.activeTools())).toEqual(sorted(NORMAL));
	});
});

describe("the default for a session", () => {
	const MESSAGE = { type: "message", message: { role: "user", content: "hi" } };
	beforeEach(() => {
		process.env.PI_BASH_MODE_DEFAULT = "1";
	});
	afterEach(() => {
		delete process.env.PI_BASH_MODE_DEFAULT;
	});

	it("leaves a new session in normal pi without PI_BASH_MODE_DEFAULT=1", async () => {
		delete process.env.PI_BASH_MODE_DEFAULT;
		const host = await start();
		expect(host.activeTools()).toContain("codemode");
		expect(host.appended).toHaveLength(0);
	});

	it("starts a new session in the bash mode without the flag, and records it", async () => {
		const host = await start();
		expect(host.activeTools().sort()).toEqual(["bash", "hide_declarations", "prune", "read", "smart_compact"]);
		expect(host.appended).toContainEqual({ customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } });
	});

	it("starts a new session from /new in the bash mode too", async () => {
		const host = makeHost();
		hosts.push(host);
		bashMode(host.pi as any);
		await host.fire("session_start", { reason: "new" });
		expect(host.activeTools()).not.toContain("codemode");
	});

	it("--normal starts a new session in normal pi", async () => {
		const host = await start({ normal: true });
		expect(host.activeTools()).toContain("codemode");
		expect(host.appended).toHaveLength(0);
	});

	it("--bash wins over --normal", async () => {
		const host = await start({ flag: true, normal: true });
		expect(host.activeTools()).not.toContain("codemode");
	});

	it("keeps a resumed session from before the default, with messages and no saved state, in normal pi", async () => {
		const host = await start({ entries: [MESSAGE] });
		expect(host.activeTools()).toContain("codemode");
		expect(host.appended).toHaveLength(0);
	});

	it("starts a new empty session that names a parent session (a fork before the first message) in the bash mode", async () => {
		const host = await start({ parentSession: "/sessions/lead.jsonl" });
		expect(host.activeTools()).not.toContain("codemode");
		expect(host.appended).toContainEqual({ customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } });
	});

	it("leaves a session kept in memory only (--no-session) in normal pi", async () => {
		const host = await start({ inMemory: true });
		expect(host.activeTools()).toContain("codemode");
	});

	it("keeps a session where the mode was turned off before any message in normal pi", async () => {
		const entries = [
			{ type: "custom", customType: "bash-mode-state", data: { enabled: true, tools: NORMAL } },
			{ type: "custom", customType: "bash-mode-state", data: { enabled: false } },
		];
		const host = await start({ entries });
		expect(host.activeTools()).toContain("codemode");
	});
});

describe("normal pi (--normal, no saved state)", () => {
	it("keeps every tool, the system prompt and the 300 s kill timeout", async () => {
		const host = await start({ normal: true });
		const before = host.activeTools();
		expect(before).toContain("codemode");
		expect(await promptOf(host)).toBeUndefined();
		expect(host.appended).toHaveLength(0);
		const tool = host.tool("bash");
		expect(tool.description).toMatch(/Default timeout 300 s, after which the process tree is killed/);
		expect(tool.parameters.properties.timeout.description).toBe("Timeout in seconds (optional, default 300)");
	});

	it("kills a command at its timeout instead of backgrounding it", async () => {
		const host = await start({ normal: true });
		const result = await runBash(host, { command: "echo a; sleep 3; echo b", timeout: 1 }).catch((e: Error) => ({
			content: [{ type: "text", text: e.message }],
		}));
		expect(textOf(result)).toMatch(/timed out after 1 seconds/);
		expect(textOf(result)).not.toContain("b\n");
		await new Promise((r) => setTimeout(r, 2500));
		expect(host.sent).toHaveLength(0);
	});

	it("restores the full tool set when a saved state turns the mode off", async () => {
		const entries = [
			{ type: "custom", customType: "bash-mode-state", data: { enabled: true } },
			{ type: "custom", customType: "bash-mode-state", data: { enabled: false } },
		];
		const host = await start({ flag: false, entries });
		expect(host.activeTools()).toContain("codemode");
	});
});
