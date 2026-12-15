import assert from "node:assert/strict";
import { test } from "node:test";
import { frame, labelColor, paintOf, type FrameTools } from "../frame.ts";

/** Plain-text stand-ins for pi-tui's ANSI-aware helpers. */
const tools: FrameTools = {
	widthOf: text => text.length,
	truncate: (text, width) => text.slice(0, Math.max(0, width)),
};
const plain = (text: string) => text;

test("an editor of two rules and its text rows gets round corners, side bars and a cell of padding", () => {
	const editor = ["──────", "hello ", "world ", "──────"];
	assert.deepEqual(frame({ lines: editor, textRows: 2, width: 10, tools, paintTop: plain, paintBottom: plain }), [
		"╭────────╮",
		"│ hello  │",
		"│ world  │",
		"╰────────╯",
	]);
});

test("the label sits in the bottom border, one rule cell before the corner", () => {
	const editor = ["──────────", "hi        ", "──────────"];
	const lines = frame({ lines: editor, textRows: 1, width: 14, tools, paintTop: plain, paintBottom: plain, label: "NORMAL" });
	assert.equal(lines[2], "╰─── NORMAL ─╯");
});

test("a label wider than the border leaves the border whole", () => {
	const editor = ["────", "hi  ", "────"];
	const lines = frame({ lines: editor, textRows: 1, width: 8, tools, paintTop: plain, paintBottom: plain, label: "NORMAL" });
	assert.equal(lines[2], "╰──────╯");
});

test("rows after the bottom border, the completion list, are indented and not framed", () => {
	const editor = ["──────", "/he   ", "──────", "→ help", "  hot "];
	const lines = frame({ lines: editor, textRows: 1, width: 10, tools, paintTop: plain, paintBottom: plain });
	assert.deepEqual(lines.slice(3), ["  → help", "    hot "]);
});

test("a text row shorter or longer than the frame is padded or cut to it", () => {
	const editor = ["────", "a", "abcdefgh", "────"];
	const lines = frame({ lines: editor, textRows: 2, width: 8, tools, paintTop: plain, paintBottom: plain });
	assert.deepEqual(lines.slice(1, 3), ["│ a    │", "│ abcd │"]);
});

test("a terminal too narrow for a frame keeps the editor as it is", () => {
	const editor = ["───", "a  ", "───"];
	assert.deepEqual(frame({ lines: editor, textRows: 1, width: 7, tools, paintTop: plain, paintBottom: plain }), editor);
});

test("the mode word is dim while typing and coloured in every other mode", () => {
	assert.equal(labelColor("INSERT"), "dim");
	assert.equal(labelColor("NORMAL 2d_"), "borderAccent");
	assert.equal(labelColor("VISUAL"), "customMessageLabel");
	assert.equal(labelColor("V-LINE j_"), "customMessageLabel");
	assert.equal(labelColor("EX w_"), "warning");
	assert.equal(labelColor("anything else"), "muted");
});

test("the corners take the colour the rule starts with", () => {
	const paint = paintOf("\x1b[38;2;1;2;3m────\x1b[39m");
	assert.equal(paint("╭"), "\x1b[38;2;1;2;3m╭\x1b[39m");
	assert.equal(paintOf("────")("╭"), "╭");
});
