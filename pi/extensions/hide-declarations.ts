/**
 * Hide Declarations Extension
 *
 * Leaves rarely used tools out of every model request while they stay active
 * and callable, directly or from codemode.
 * The message that needs them carries the call syntax instead:
 *
 * - `smart_compact`: every smart-compaction steering message says the tool is
 *   callable and names `smart_compact({ handoff })`; without that, models read
 *   the missing declaration as "unavailable" and stop calling it.
 * - `prune`: the smart-compaction reminders that recommend it name `prune({})`
 *   and say it is callable, the same way.
 *
 * pi's `prepareLoadout` hook does the hiding; it belongs to a tool, so this
 * registers an inert one and hides it too. Tested on 15 Oct 2026: a hidden
 * tool still runs when called directly or through codemode.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const GATE = "hide_declarations";
/** Exported so another extension (a startup header, say) can count what the model sees. */
export const HIDDEN = ["smart_compact", "prune", GATE];

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: GATE,
		label: "Hide declarations",
		description: "Internal; does nothing.",
		parameters: Type.Object({}),
		prepareLoadout: (loadout) => {
			const declared = new Set(loadout.declared.map((t) => t.name));
			return { hiddenDeclarations: HIDDEN.filter((name) => declared.has(name)) };
		},
		async execute() {
			return { content: [{ type: "text", text: "This tool does nothing." }], details: {}, isError: true };
		},
	});
}
