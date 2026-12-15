/**
 * Editor frame: a rounded box around the prompt editor instead of two rules.
 *
 * - wraps whichever editor is installed (pi-vim's, or pi's own), so its keys and behaviour stay untouched;
 * - the box takes the colour of the editor's rules, which pi sets from the thinking level and the bash mode;
 * - pi-vim's mode moves from a reverse-video block to a plain word in the bottom border, dim while typing;
 * - the completion list under the editor stays unframed.
 *
 * The mode word is read from pi-vim's private `getModeLabel`; when an update renames it, pi-vim's own label shows
 * inside the box again and nothing else changes.
 */

import { CustomEditor, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { frame, labelColor, MIN_WIDTH, paintOf, SIDE, type FrameTools } from "./frame.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

/** Marks the factory this extension installed, so it never frames its own frame. */
const FRAMED = Symbol.for("pi.editor-frame.factory");

const tools: FrameTools = {
	widthOf: visibleWidth,
	truncate: (text, width) => truncateToWidth(text, width, ""),
};

/** The parts of an editor instance the frame reaches into; all optional, since the editor is someone else's. */
interface EditorInternals {
	render(width: number): string[];
	handleMouse?(event: { x: number; width: number }): unknown;
	renderedVisibleLineCount?: number;
	getModeLabel?(): string;
}

function addFrame(editor: EditorInternals, ui: ExtensionContext["ui"]): void {
	const render = editor.render.bind(editor);
	const modeLabel = typeof editor.getModeLabel === "function" ? editor.getModeLabel.bind(editor) : undefined;
	if (modeLabel) editor.getModeLabel = () => "";

	editor.render = width => {
		if (width < MIN_WIDTH) return render(width);
		const lines = render(width - 2 * SIDE);
		const textRows = editor.renderedVisibleLineCount;
		if (typeof textRows !== "number") return lines;
		const word = modeLabel?.().trim();
		return frame({
			lines,
			textRows,
			width,
			tools,
			paintTop: paintOf(lines[0] ?? ""),
			paintBottom: paintOf(lines[textRows + 1] ?? ""),
			label: word ? ui.theme.fg(labelColor(word), word) : undefined,
		});
	};

	const handleMouse = editor.handleMouse?.bind(editor);
	if (handleMouse) {
		editor.handleMouse = event =>
			event.width < MIN_WIDTH
				? handleMouse(event)
				: handleMouse({ ...event, x: Math.max(0, event.x - SIDE), width: event.width - 2 * SIDE });
	}
}

/** The editor factory with the frame around what it builds; pi's own editor when there is none. */
function framed(factory: EditorFactory | undefined, ui: ExtensionContext["ui"]): EditorFactory {
	if (factory && (factory as unknown as Record<symbol, unknown>)[FRAMED]) return factory;
	const result: EditorFactory = (tui, theme, keybindings) => {
		const editor = factory ? factory(tui, theme, keybindings) : new CustomEditor(tui, theme, keybindings);
		addFrame(editor as unknown as EditorInternals, ui);
		return editor;
	};
	(result as unknown as Record<symbol, unknown>)[FRAMED] = true;
	return result;
}

export default function (pi: ExtensionAPI) {
	// pi-vim installs its editor in its own session_start handler and replaces whatever is there. Handlers run in
	// load order with awaits between them, so neither running last nor a timer is reliable: `ctx.ui` is one object
	// shared by every extension, and its `setEditorComponent` is wrapped once so that any editor installed from now
	// on gets the frame. The editor already in place, or pi's own, is framed right away.
	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		const ui = ctx.ui as ExtensionContext["ui"] & Record<symbol, unknown>;
		if (!ui[FRAMED]) {
			const install = ui.setEditorComponent.bind(ui);
			ui.setEditorComponent = factory => install(framed(factory, ui));
			ui[FRAMED] = true;
		}
		ui.setEditorComponent(ui.getEditorComponent());
	});
}
