// How the guards of normal pi behave in the bash mode: prefer-read steps aside (cat and sed are the way to read
// there), safe-write extends to bash's write paths (wr, plain > redirection), local-bash-cap leaves the mode's
// already capped results alone.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import localBashCap from "../../local-bash-cap/index.ts";
import preferRead from "../../prefer-read.ts";
import safeWrite from "../../safe-write.ts";
import { bashWriteTargets } from "../../shared/bash-write-targets.ts";
import bashMode from "../index.ts";
import { makeHost } from "./host.ts";

let hosts: ReturnType<typeof makeHost>[] = [];
// safe-write lets temp folders through, so the files it must protect live outside them.
let projects: string;
beforeAll(() => {
	process.env.PI_BASH_MODE_LOG_DIR = mkdtempSync(join(tmpdir(), "bash-mode-logs-"));
	const cache = join(homedir(), ".cache");
	mkdirSync(cache, { recursive: true });
	projects = mkdtempSync(join(cache, "bash-mode-tests-"));
});
afterAll(() => rmSync(projects, { recursive: true, force: true }));
afterEach(async () => {
	for (const h of hosts) await h.fire("session_shutdown", { reason: "quit" });
	hosts = [];
});

async function hostWith(mode: boolean, ...exts: ((pi: any) => void)[]) {
	const host = makeHost({ flag: mode, normal: !mode, cwd: mkdtempSync(join(projects, "cwd-")) });
	hosts.push(host);
	bashMode(host.pi as any);
	for (const ext of exts) ext(host.pi);
	await host.fire("session_start", { reason: "startup" });
	return host;
}

const bash = (host: ReturnType<typeof makeHost>, command: string) =>
	host.fire("tool_call", { toolName: "bash", toolCallId: "c1", input: { command } });

describe("prefer-read", () => {
	it("blocks cat in normal pi and lets it through in the bash mode", async () => {
		const normal = await hostWith(false, preferRead);
		expect((await bash(normal, "cat README.md"))?.block).toBe(true);
		const mode = await hostWith(true, preferRead);
		expect(await bash(mode, "cat README.md")).toBeUndefined();
	});
});

describe("safe-write in the bash mode", () => {
	async function setup(mode = true) {
		const host = await hostWith(mode, safeWrite);
		writeFileSync(join(host.cwd, "existing.txt"), "keep me\n");
		mkdirSync(join(host.cwd, "sub"));
		writeFileSync(join(host.cwd, "sub", "deep.txt"), "x\n");
		return host;
	}

	it("blocks wr and a plain > redirection onto an existing file, pointing to edt", async () => {
		const host = await setup();
		for (const cmd of [
			"wr existing.txt <<'EOF'\nnew\nEOF",
			"echo hi > existing.txt",
			"echo hi >existing.txt",
			"date 1> sub/deep.txt",
			"make &> existing.txt",
			`printf x > ${join(host.cwd, "existing.txt")}`,
			"true && wr sub/deep.txt < /dev/null",
		]) {
			const r = await bash(host, cmd);
			expect(r?.block, cmd).toBe(true);
			expect(r?.reason, cmd).toMatch(/edt/);
		}
	});

	it("lets appends, fd duplication, new files, temp and device targets, edt and quoted or heredoc text through", async () => {
		const host = await setup();
		for (const cmd of [
			"echo hi >> existing.txt",
			"ls 2>&1 | head",
			"cmd >&2",
			"echo hi > new.txt",
			"wr sub/new.md <<'EOF'\nx\nEOF",
			"echo hi > /dev/null",
			`echo hi > ${join(tmpdir(), "whatever.txt")}`,
			"echo log > /var/tmp/some.log",
			"edt existing.txt <<'EOF'\n<<<<<<< SEARCH\nkeep me\n=======\nkept\n>>>>>>> REPLACE\nEOF",
			"echo 'a > existing.txt'",
			'echo "x > existing.txt"',
			"wr new2.txt <<'EOF'\necho > existing.txt\nEOF",
			"[[ 2 > 1 ]] || true",
		]) {
			expect(await bash(host, cmd), cmd).toBeUndefined();
		}
	});

	it("does not touch bash in normal pi", async () => {
		const host = await setup(false);
		expect(await bash(host, "echo hi > existing.txt")).toBeUndefined();
		expect(await bash(host, "wr existing.txt < /dev/null")).toBeUndefined();
	});
});

describe("bashWriteTargets", () => {
	it("finds wr paths and > targets, not >> or fd duplications", () => {
		expect(bashWriteTargets("wr a.txt <<'EOF'\nb > c\nEOF")).toEqual(["a.txt"]);
		expect(bashWriteTargets("x > out; y >> app; z 2>&1; w 2> err")).toEqual(["out", "err"]);
		expect(bashWriteTargets("echo '> q' \"> r\"")).toEqual([]);
		expect(bashWriteTargets("cd sub && wr ~/f.md < x")).toEqual(["~/f.md"]);
	});
});

describe("local-bash-cap", () => {
	it("leaves a bash result alone in the bash mode, where it is already capped", async () => {
		const host = await hostWith(true, localBashCap);
		(host.ctx as any).model = { provider: "omlx" };
		const text = "x\n".repeat(6000);
		const r = await host.fire("tool_result", { toolName: "bash", toolCallId: "c1", content: [{ type: "text", text }], details: {} });
		expect(r).toBeUndefined();
	});

	it("still caps it for a local model in normal pi", async () => {
		const host = await hostWith(false, localBashCap);
		(host.ctx as any).model = { provider: "omlx" };
		const text = "x\n".repeat(6000);
		const r = await host.fire("tool_result", { toolName: "bash", toolCallId: "c1", content: [{ type: "text", text }], details: {} });
		expect(r?.content?.[0]?.text).toMatch(/cut from the middle/);
	});
});
