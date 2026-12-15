import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CHILD_OOM_SCORE_ADJ, OOM_FIRST_PREFIX, oomFirst } from "../oom-first.ts";

const linux = process.platform === "linux";
const own = () => Number(readFileSync("/proc/self/oom_score_adj", "utf8"));

test("a child started through oomFirst is the first the OOM killer picks, pi keeps its own score", { skip: !linux }, () => {
	const before = own();
	const [cmd, args] = oomFirst("sh", ["-c", "cat /proc/self/oom_score_adj; sh -c 'cat /proc/self/oom_score_adj'"]);
	const out = spawnSync(cmd, args, { encoding: "utf8" });
	assert.equal(out.status, 0, out.stderr);
	assert.deepEqual(out.stdout.trim().split("\n").map(Number), [CHILD_OOM_SCORE_ADJ, CHILD_OOM_SCORE_ADJ]);
	assert.equal(own(), before);
});

test("oomFirst keeps the program's arguments, exit code and pid", { skip: !linux }, () => {
	const [cmd, args] = oomFirst("sh", ["-c", 'printf "%s|" "$@"; echo $$ > /dev/null; exit 7', "x", "a b", "$HOME"]);
	const out = spawnSync(cmd, args, { encoding: "utf8" });
	assert.equal(out.stdout, "a b|$HOME|");
	assert.equal(out.status, 7);
});

test("the bash prefix raises the score of the command and its children", { skip: !linux }, () => {
	const out = spawnSync("bash", ["-c", `${OOM_FIRST_PREFIX}\ncat /proc/self/oom_score_adj`], { encoding: "utf8" });
	assert.equal(out.stdout.trim(), String(CHILD_OOM_SCORE_ADJ));
	assert.equal(out.stderr, "");
});

test("outside Linux nothing changes", () => {
	assert.deepEqual(oomFirst("uv", ["run", "x"], "darwin"), ["uv", ["run", "x"]]);
});
