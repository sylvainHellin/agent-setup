/**
 * /branch [name]
 *
 * Opens a side quest: forks the current session (`pi --fork <session file>`)
 * into a new Rex tab beside this one, in this pi's Rex session and cwd, so a
 * tangent gets the full context without landing in the main conversation.
 * The tab is shown, labelled "<name> (branch)" (`shared/rex-tab.ts`), and
 * closes when the fork's pi exits; it outlives this pi.
 * The fork restores model, thinking level and extension state from the
 * session entries, so no flags are passed for them.
 * The optional argument becomes the new session name (`--name`) and the tab label.
 */

import { existsSync } from "node:fs";
import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { openTab, tabLabel } from "./shared/rex-tab.ts";

export default function (pi: ExtensionAPI) {
	pi.registerCommand("branch", {
		description: "Fork this session into a new Rex tab for a side quest; optional arg names it",
		handler: async (args, ctx) => {
			const fail = (msg: string) => ctx.ui.notify(`/branch: ${msg}`, "error");

			if (!process.env.REX_BLOCK) return fail("needs a Rex pane (no REX_BLOCK here).");
			const sm = ctx.sessionManager;
			const file = sm.getSessionFile();
			if (!file || !existsSync(file)) {
				return fail("this session has no file on disk yet (ephemeral, or nothing answered so far).");
			}

			const given = args.trim();
			const parentName = sm.getSessionName();
			// Without --name the fork inherits the parent's name, which makes the two indistinguishable in /resume.
			const sessionName = given || (parentName ? `${parentName} (branch)` : undefined);
			const label = tabLabel(given || parentName || basename(ctx.cwd), "branch");

			const argv = ["pi", "--fork", file, ...(sessionName ? ["--name", sessionName] : [])];
			try {
				await openTab({ label, argv, cwd: ctx.cwd, focus: true });
			} catch (e) {
				return fail(`could not open a tab: ${(e as Error).message}`);
			}

			const busy = ctx.isIdle() ? "" : " The current turn is still running; the branch starts from its last saved message.";
			ctx.ui.notify(`/branch: side quest "${sessionName ?? label}" open in tab "${label}".${busy}`, "info");
		},
	});
}
