/**
 * Compact tool rows: a call is one line, `✓ bash  cd ~/code/app && git status +2 · 12 lines · 3.4s`.
 *
 * - the mark is the status: `○` running, `✓` done, `✗` failed;
 * - then the tool, the first line of the call and how many more lines it has, and a dim summary of the result;
 * - a running or failed call keeps the last lines of its output under the row;
 * - the expand key or a click shows the tool's own full view, call and output, under the same mark.
 *
 * The row draws itself (`renderShell: "self"`), so a call has no box and no background.
 * Print and RPC modes do not render tools and stay unchanged, and `/export` keeps each tool's own view.
 */

import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionAPI, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Component, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { fromHtmlExport, headline, summary, TAIL_LINES, tail } from "./row.ts";

/** What pi hands a tool renderer; the package exports the type only through the tool definition. */
type ToolRenderContext = Parameters<NonNullable<ToolDefinition["renderCall"]>>[2];

/** Where a result leaves its text for the call row, in the renderer state both share. */
const OUTPUT = Symbol.for("pi.compact-tools.output");

type Mouse = Parameters<NonNullable<Component["handleMouse"]>>[0];

function textOf(result: { content?: Array<{ type: string; text?: string }> }): string {
	return (result.content ?? [])
		.filter(block => block.type === "text")
		.map(block => stripVTControlCharacters(block.text ?? "").replace(/\r/g, "").replace(/\t/g, "   "))
		.join("\n");
}

function mark(theme: Theme, context: ToolRenderContext): string {
	if (context.isError) return theme.fg("error", "✗");
	if (context.isPartial) return theme.fg("muted", "○");
	return theme.fg("success", "✓");
}

/** The call: one row when collapsed, the tool's own call view behind the mark when expanded. */
class CallRow implements Component {
	inner!: Component;
	private toolName = "";
	private args: unknown;
	private theme!: Theme;
	private context!: ToolRenderContext;

	set(toolName: string, args: unknown, theme: Theme, context: ToolRenderContext, inner: Component): this {
		this.toolName = toolName;
		this.args = args;
		this.theme = theme;
		this.context = context;
		this.inner = inner;
		return this;
	}

	render(width: number): string[] {
		const { theme, context } = this;
		const pad = " ".repeat(context.outputPad);
		const room = Math.max(1, width - 2 * context.outputPad);
		const lead = `${mark(theme, context)} `;
		if (context.expanded) {
			return this.inner.render(Math.max(1, room - 2)).map((line, i) => `${pad}${i === 0 ? lead : "  "}${line}`);
		}
		const { text, more } = headline(this.toolName, this.args, homedir());
		let row = `${lead}${theme.fg("muted", this.toolName)}  ${theme.fg("toolTitle", text || "…")}`;
		if (more > 0) row += theme.fg("muted", ` +${more}`);
		const output = context.state[OUTPUT] as string | undefined;
		const details: string[] = [];
		if (!context.isPartial && output !== undefined) details.push(summary(output, context.durationMs));
		else if (typeof context.state.startedAt === "number") {
			const seconds = Math.floor((Date.now() - context.state.startedAt) / 1000);
			if (seconds >= 1) details.push(`${seconds}s`);
		}
		if (details.length > 0) row += theme.fg("dim", ` · ${details.join(" · ")}`);
		return [pad + truncateToWidth(row, room, "…")];
	}

	handleMouse(event: Mouse) {
		return this.context.expanded ? this.inner.handleMouse?.(event) : undefined;
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** The result: nothing when collapsed and fine, its last lines while running or failed, the tool's own view when expanded. */
class ResultView implements Component {
	inner!: Component;
	private theme!: Theme;
	private context!: ToolRenderContext;
	private output = "";

	set(output: string, theme: Theme, context: ToolRenderContext, inner: Component): this {
		this.output = output;
		this.theme = theme;
		this.context = context;
		this.inner = inner;
		return this;
	}

	render(width: number): string[] {
		const { theme, context } = this;
		const indent = " ".repeat(context.outputPad + 2);
		const room = Math.max(1, width - 2 * context.outputPad - 2);
		if (context.expanded) {
			// The built-in views open with a blank row that separated them from their box title.
			const lines = this.inner.render(room);
			const first = lines.findIndex(line => stripVTControlCharacters(line).trim() !== "");
			return lines.slice(Math.max(0, first)).map(line => indent + line);
		}
		if (!context.isError && !context.isPartial) return [];
		return tail(this.output, TAIL_LINES).map(
			line => indent + theme.fg(context.isError ? "toolOutput" : "dim", truncateToWidth(line, room, "…")),
		);
	}

	handleMouse(event: Mouse) {
		return this.context.expanded ? this.inner.handleMouse?.(event) : undefined;
	}

	invalidate(): void {
		this.inner.invalidate();
	}
}

/** The tool's renderer gets back the component it returned last time, not the row around it. */
function unwrapped<T extends ToolRenderContext>(context: T): T {
	const last = context.lastComponent;
	return last instanceof CallRow || last instanceof ResultView ? { ...context, lastComponent: last.inner } : context;
}

export default function (pi: ExtensionAPI) {
	pi.registerToolRenderer((toolName, next) => {
		const base = next();
		// An exported page keeps each tool's own view: a row there would be cut to one line and marked as running.
		if (fromHtmlExport()) return base;
		return {
			renderShell: "self",
			renderCall(args, theme, context) {
				const inner =
					base?.renderCall?.(args, theme, unwrapped(context)) ??
					new Text(`${theme.fg("toolTitle", theme.bold(toolName))}\n${JSON.stringify(args, null, 2)}`, 0, 0);
				const row = context.lastComponent instanceof CallRow ? context.lastComponent : new CallRow();
				return row.set(toolName, args, theme, context, inner);
			},
			renderResult(result, options, theme, context) {
				const output = textOf(result);
				context.state[OUTPUT] = output;
				const inner =
					base?.renderResult?.(result, options, theme, unwrapped(context)) ??
					new Text(`\n${theme.fg("toolOutput", output.trimEnd())}`, 0, 0);
				const view = context.lastComponent instanceof ResultView ? context.lastComponent : new ResultView();
				return view.set(output, theme, context, inner);
			},
		};
	});
}
