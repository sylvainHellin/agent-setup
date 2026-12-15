/**
 * Guardrails Extension
 *
 * Three-tier model for intercepting bash commands:
 *   1. Hard block: bare pip/pip3 install/uninstall (always wrong given uv workflow)
 *   2. Prompt for confirmation: all other package management operations
 *   3. Prompt for confirmation: destructive file/system operations
 *      (rm -rf, chmod -R 777, dd to disk, mkfs, diskutil, rsync --delete,
 *      find -delete, docker volume/prune, rclone/aws purge, tmutil delete,
 *      git push --force, crontab -r, etc.)
 *
 * Unrecoverable git working-tree operations (reset --hard, clean -f,
 * checkout --, restore without --staged) are hard-blocked in tier 1.
 * An `rm` whose targets all sit under /tmp, /var/tmp or $TMPDIR passes
 * without a prompt. Without a UI (unattended subagent runs), destructive
 * commands and global installs are blocked; project-local installs run.
 *
 * A command headed for the prompt must open with a dangerous command
 * explanation (`# <what it does and why>`) and do one thing
 * (`shared/command-explanation.ts`); otherwise it is refused with the fix, and
 * the prompt shows the explanation above the command. Leading comment lines are
 * cut before any pattern or the tmp exemption sees the command.
 */

import { appendFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { withQuietSpinner } from "./shared/quiet-ui.js";
import { approvalProblem, splitExplanation } from "./shared/command-explanation.js";
import { classifyCommand } from "./shared/guardrail-rules.js";

// Ask the user to approve a command. Any failure of the UI itself, most often
// a session-bound ctx gone stale after a session replacement, which makes
// ctx.ui throw, returns "unavailable" so the caller can fail closed instead
// of turning the guardrail into a hard tool error.
interface ConfirmCtx {
	hasUI: boolean;
	ui: {
		select(prompt: string, options: string[], opts?: { timeout?: number }): Promise<string | undefined>;
		setWorkingIndicator(options?: { frames?: string[]; intervalMs?: number }): void;
	};
}

// `hasUI` is session-bound and throws once the ctx is stale, so a plain read is
// not safe inside the hook.
function hasUI(ctx: ConfirmCtx): boolean {
	try {
		return ctx.hasUI;
	} catch {
		return false;
	}
}

// An unanswered prompt is rejected after this long, so an agent never sits for
// hours on an approval nobody is there to give. pi's select() shows the
// countdown in the prompt title and resolves undefined on expiry, the same
// value Escape produces, so expiry is told apart by the time elapsed.
// `PI_GUARDRAILS_CONFIRM_TIMEOUT_MS` overrides it, for live tests.
const CONFIRM_TIMEOUT_MS = Number(process.env.PI_GUARDRAILS_CONFIRM_TIMEOUT_MS) || 5 * 60 * 1000;
const CONFIRM_TIMEOUT_LABEL =
	CONFIRM_TIMEOUT_MS >= 60_000 ? `${Math.round(CONFIRM_TIMEOUT_MS / 60_000)} minutes` : `${Math.round(CONFIRM_TIMEOUT_MS / 1000)} seconds`;

async function confirm(
	ctx: ConfirmCtx,
	prompt: string,
	toolName: string,
): Promise<"yes" | "no" | "timeout" | "unavailable"> {
	const started = Date.now();
	let choice: string | undefined;
	try {
		choice = await withQuietSpinner(
			ctx,
			async () =>
				(choice = await ctx.ui.select(prompt, ["Yes", "No"], { timeout: CONFIRM_TIMEOUT_MS })),
			{ toolName },
		);
		if (choice === "Yes") return "yes";
		// The countdown ticks once a second and only ever runs late, so a 1 s
		// margin cannot mistake an Escape for an expiry.
		if (choice === undefined && Date.now() - started >= CONFIRM_TIMEOUT_MS - 1000) return "timeout";
		return "no";
	} catch (err) {
		// console.error is swallowed by the TUI, so keep a durable trace: which
		// call threw, after how long, and whether an answer had already come back.
		const entry = {
			ts: new Date().toISOString(),
			waitedMs: Date.now() - started,
			answered: choice ?? null,
			toolName,
			error: err instanceof Error ? err.stack : String(err),
		};
		appendFile(CONFIRM_ERROR_LOG, `${JSON.stringify(entry)}\n`).catch(() => {});
		return "unavailable";
	}
}

const CONFIRM_ERROR_LOG = join(homedir(), ".pi", "agent", "guardrails-confirm-errors.jsonl");

const UI_UNAVAILABLE_REASON =
	"blocked: the confirmation prompt could not be shown, so approval could not be obtained. " +
	"This usually means the session context went stale after a session replacement; run /reload, " +
	"or run the command yourself in a shell.";

const TIMEOUT_REASON =
	`blocked: the user did not answer the approval prompt within ${CONFIRM_TIMEOUT_LABEL}, so they are probably not ` +
	"at the computer at the moment. The command was not run. Do not retry it right away: " +
	"carry on with any work that does not depend on it, then end your turn by telling the user the exact " +
	"command still waiting for their approval.";

// Notifications (bell + desktop toast) are fired by withQuietSpinner ->
// notifyInputNeeded on entry;
// the toolName passed below becomes the notification body. pi reports the
// select() prompt as blocked natively, with the prompt as the message.

// The patterns, the tmp-rm exemption and the classifier live in
// shared/guardrail-rules.ts, free of I/O and covered by shared/tests/.

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return undefined;

		const raw = event.input.command as string;
		if (!raw) return undefined;
		const { explanation, body: command } = splitExplanation(raw);
		if (!command) return undefined;

		const verdict = classifyCommand(command);
		// Tier 1, hard block: no prompt, no override.
		if (verdict.kind === "block") return { block: true, reason: verdict.reason };
		if (verdict.kind === "allow") return undefined;

		// Tier 2, unattended (no UI, a subagent run): block anything that
		// installs outside the project; project-local installs run unattended.
		if (verdict.kind === "package" && !hasUI(ctx)) {
			if (verdict.global) {
				return {
					block: true,
					reason:
						"Global package installation blocked for unattended runs: it changes the machine " +
						"beyond the project. Report the need to the main agent instead; project-local " +
						"installs (venv, node_modules) are allowed.",
				};
			}
			return undefined;
		}

		const label = verdict.kind === "package" ? "Package management" : "Destructive command";
		if (verdict.kind === "destructive" && !hasUI(ctx)) {
			return {
				block: true,
				reason: "Destructive command blocked (no UI for confirmation).",
			};
		}

		const problem = approvalProblem(raw);
		if (problem) return { block: true, reason: problem };

		const choice = await confirm(
			ctx,
			`${label}: ${explanation}\n\n  ${command}\n\nAllow?`,
			verdict.kind === "package" ? "guardrail: confirm package install" : "guardrail: confirm destructive command",
		);

		if (choice === "unavailable") return { block: true, reason: `${label} ${UI_UNAVAILABLE_REASON}` };
		if (choice === "timeout") return { block: true, reason: `${label} ${TIMEOUT_REASON}` };
		if (choice !== "yes") return { block: true, reason: `${label} blocked by user` };
		return undefined;
	});
}
