import assert from "node:assert/strict";
import { test } from "node:test";
import { fromHtmlExport, headline, summary, tail } from "../row.ts";

const HOME = "/Users/someone";

test("a bash headline is the first non-blank line of the command, with the count of the lines after it", () => {
	assert.deepEqual(headline("bash", { command: "\ncd ~/code/app && git status\nrg -n foo\n\nls\n" }, HOME), {
		text: "cd ~/code/app && git status",
		more: 2,
	});
	assert.deepEqual(headline("bash", { command: "ls" }, HOME), { text: "ls", more: 0 });
});

test("a read headline is the path with the home folder as ~ and the line range the call asks for", () => {
	assert.deepEqual(headline("read", { path: "/Users/someone/docs/a.md", offset: 10, limit: 50 }, HOME), {
		text: "~/docs/a.md:10-59",
		more: 0,
	});
	assert.deepEqual(headline("read", { path: "/etc/hosts" }, HOME), { text: "/etc/hosts", more: 0 });
	// A folder that only shares the prefix of the home folder is not inside it.
	assert.equal(headline("read", { path: "/Users/someone-else/a.md" }, HOME).text, "/Users/someone-else/a.md");
});

test("any other tool is named by its first text argument, else by its arguments as JSON", () => {
	assert.deepEqual(headline("python", { timeout: 5, code: "import os\nprint(1)\n" }, HOME), { text: "import os", more: 1 });
	assert.deepEqual(headline("sessions", { limit: 3 }, HOME), { text: '{"limit":3}', more: 0 });
	assert.deepEqual(headline("prune", {}, HOME), { text: "", more: 0 });
});

test("a headline survives arguments that are still streaming in", () => {
	assert.deepEqual(headline("bash", {}, HOME), { text: "", more: 0 });
	assert.deepEqual(headline("read", undefined, HOME), { text: "", more: 0 });
});

test("the summary counts the lines of the output and adds the duration from one second on", () => {
	assert.equal(summary("a\nb\nc\n", 400), "3 lines");
	assert.equal(summary("only\n", 999), "1 line");
	assert.equal(summary("a\nb", 1000), "2 lines · 1.0s");
	assert.equal(summary("a\nb", 83_400), "2 lines · 83s");
	assert.equal(summary("  \n", undefined), "no output");
});

test("the tail keeps the last non-blank lines", () => {
	assert.deepEqual(tail("a\n\nb\nc\n\n", 2), ["b", "c"]);
	assert.deepEqual(tail("a", 3), ["a"]);
	assert.deepEqual(tail("", 3), []);
});

test("a renderer asked for by the HTML export is told apart from one the transcript asks for", () => {
	// Frames as pi 1.8.0 prints them: it runs from a bundle, so only the function names tell.
	const chunk = "file:///x/pi-coding-agent/dist/bundle/chunks/chunk-F5RK6SS3.js";
	const resolver = [
		"Error",
		"    at Array.<anonymous> (/x/extensions/compact-tools/index.ts:138:7)",
		`    at resolve15 (${chunk}:508:15010)`,
		`    at ExtensionRunner.resolveToolRenderers (${chunk}:508:15058)`,
	];
	const exportStack = [
		...resolver,
		`    at getToolRenderers (${chunk}:876:7864)`,
		`    at Object.renderResult (${chunk}:856:9493)`,
		`    at preRenderCustomTools (${chunk}:856:2127)`,
		`    at exportSessionToHtml (${chunk}:856:2763)`,
		`    at AgentSession.exportToHtml (${chunk}:876:7978)`,
	].join("\n");
	const transcriptStack = [
		...resolver,
		`    at ToolExecutionComponent.getCallRenderer (${chunk}:900:120)`,
		`    at ToolExecutionComponent.updateDisplay (${chunk}:900:480)`,
	].join("\n");
	assert.equal(fromHtmlExport(exportStack), true);
	assert.equal(fromHtmlExport(transcriptStack), false);
	assert.equal(fromHtmlExport(""), false);
});
