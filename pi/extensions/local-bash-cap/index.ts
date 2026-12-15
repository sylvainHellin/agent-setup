/**
 * local-bash-cap: bash results of at most 8 KB for a model run on this machine.
 *
 * pi's bash tool keeps the last 50 KB or 2000 lines of a command's output.
 * Every new token of a result has to be prefilled once, and a local oMLX
 * model prefills about 25k tokens a minute, so one such result costs it a
 * minute before the next token; a hosted model reads it in seconds. When the
 * session's provider is local, the `tool_result` handler cuts what the model
 * sees to about 2 KB of head and 6 KB of tail around one notice line naming
 * the full-output log: pi's own when it saved one, else a private temp file
 * written here. `details` and `structuredContent` (codemode callers, never
 * the model) stay as pi made them.
 *
 * pi's log path comes from its result data: `details.fullOutputPath`, or for
 * a timeout or an abort (a thrown error, whose result has empty `details`)
 * the path its streamed `tool_execution_update`s reported. Only when both are
 * missing is pi's own notice at the end of the text read.
 *
 * `read` stays uncapped: it pages with `offset` and `limit`, and the model
 * asks for that range itself.
 *
 * In the bash mode (../bash-mode) the bash tool caps its own results with the
 * same cut, so this handler leaves them alone rather than cut them twice.
 */

import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { capText, fullOutputPathOf, LOCAL_BASH_MAX_BYTES } from "./src/cap.ts";

/** Providers that run the model on this machine; prune's LOCAL_PROVIDERS (prune/src/auto-config.ts) holds the same set. */
export const LOCAL_PROVIDERS: ReadonlySet<string> = new Set(["omlx"]);

type Block = { type: string; text?: string };

/** A new file only this user can read, under a fresh `mkdtemp` directory, holding `text`. */
export function writePrivateLog(text: string): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-bash-local-"));
	const path = join(dir, "output.log");
	writeFileSync(path, text, { flag: "wx", mode: 0o600 });
	return path;
}

const bashModeOn = () => Boolean((globalThis as { __bashMode?: { enabled?: boolean } }).__bashMode?.enabled);

const isLocal = (ctx: { model?: { provider?: string } }) => {
	const provider = ctx.model?.provider;
	return !!provider && LOCAL_PROVIDERS.has(provider);
};

export default function localBashCap(pi: ExtensionAPI) {
	/** The full-output path pi's streamed updates reported, per running bash call. */
	const streamed = new Map<string, string>();

	pi.on("tool_execution_update", (event, ctx) => {
		if (event.toolName !== "bash" || !isLocal(ctx)) return;
		const path = event.partialResult?.details?.fullOutputPath;
		if (typeof path === "string" && path) streamed.set(event.toolCallId, path);
	});
	pi.on("tool_execution_end", (event) => {
		streamed.delete(event.toolCallId);
	});

	pi.on("tool_result", (event, ctx) => {
		if (event.toolName !== "bash") return;
		const streamedPath = streamed.get(event.toolCallId);
		streamed.delete(event.toolCallId);
		if (!isLocal(ctx) || bashModeOn()) return;
		const blocks = (event.content ?? []) as Block[];
		if (!blocks.length || blocks.some((b) => b.type !== "text")) return;
		const text = blocks.map((b) => b.text ?? "").join("");
		if (Buffer.byteLength(text, "utf8") <= LOCAL_BASH_MAX_BYTES) return;

		const path = fullOutputPathOf(event.details, text, { streamedPath }) ?? writePrivateLog(text);
		const capped = capText(text, { fullOutputPath: path });
		if (capped === undefined) return;
		return { content: [{ type: "text", text: capped }], details: event.details, structuredContent: event.structuredContent };
	});
}
