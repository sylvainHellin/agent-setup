/**
 * Pure helpers for the editor frame: the editor's rows in, the framed rows out.
 * Kept free of pi imports so `node --test` runs them without the pi runtime.
 */

/** Columns the frame takes on each side: the bar and a cell of padding. */
export const SIDE = 2;

/** Below this many columns the editor stays as it is. */
export const MIN_WIDTH = 8;

/** ANSI-aware measuring and cutting, pi-tui's `visibleWidth` and `truncateToWidth` at runtime. */
export interface FrameTools {
	widthOf(text: string): number;
	truncate(text: string, width: number): string;
}

export interface FrameInput {
	/** The editor rendered `2 * SIDE` columns narrower than `width`: top rule, text rows, bottom rule, then the completion list. */
	lines: string[];
	/** Text rows between the two rules. */
	textRows: number;
	/** Columns of the framed editor. */
	width: number;
	tools: FrameTools;
	/** Colours of the top rule (also the side bars) and of the bottom rule. */
	paintTop: (text: string) => string;
	paintBottom: (text: string) => string;
	/** A styled word for the bottom border, such as the vim mode. */
	label?: string;
}

/** The theme colour of a mode word: quiet while typing, pi-vim's own mode colours otherwise. */
export function labelColor(label: string): "dim" | "borderAccent" | "customMessageLabel" | "warning" | "muted" {
	if (label.startsWith("INSERT")) return "dim";
	if (label.startsWith("NORMAL")) return "borderAccent";
	if (label.startsWith("VISUAL") || label.startsWith("V-LINE")) return "customMessageLabel";
	if (label.startsWith("EX")) return "warning";
	return "muted";
}

const SGR_PREFIX = /^(?:\x1b\[[0-9;:]*m)+/;

/** A painter in the colour a rule starts with, so corners and side bars match it whoever coloured the rule. */
export function paintOf(rule: string): (text: string) => string {
	const prefix = SGR_PREFIX.exec(rule)?.[0];
	return prefix ? text => `${prefix}${text}\x1b[39m` : text => text;
}

export function frame({ lines, textRows, width, tools, paintTop, paintBottom, label }: FrameInput): string[] {
	const bottomRow = textRows + 1;
	if (width < MIN_WIDTH || lines.length <= bottomRow) return lines;
	const inner = width - 2 * SIDE;
	const side = paintTop("│");
	return lines.map((line, row) => {
		if (row === 0) return paintTop("╭─") + line + paintTop("─╮");
		if (row < bottomRow) {
			const gap = inner - tools.widthOf(line);
			const text = gap >= 0 ? line + " ".repeat(gap) : tools.truncate(line, inner);
			return `${side} ${text} ${side}`;
		}
		if (row > bottomRow) return " ".repeat(SIDE) + line;
		// The label ends one rule cell before the corner and needs one more before it to read as part of the border.
		const labelWidth = label ? tools.widthOf(label) : 0;
		const rule = label && inner >= labelWidth + 3 ? `${tools.truncate(line, inner - labelWidth - 2)} ${label} ` : line;
		return paintBottom("╰─") + rule + paintBottom("─╯");
	});
}
