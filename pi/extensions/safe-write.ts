/**
 * safe-write: whole-file writes only create files, existing files change through exact replacements.
 *
 * Normal pi: the `write` tool refuses a path that exists and points to `edit`.
 * Bash mode (./bash-mode, no write or edit tool): bash calls get the same rule for the writes the mode's
 * prompt teaches, `wr <path>` and a plain `>` redirection, and the refusal points to `edt`. Appends, temp
 * and device targets pass; writes through other programs (cp, mv, tee, sed -i, scripts) are not seen
 * (../shared/bash-write-targets.ts).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createWriteTool } from "@earendil-works/pi-coding-agent";
import { existsSync, realpathSync, statSync } from "fs";
import { tmpdir } from "os";
import { bashWriteTargets } from "./shared/bash-write-targets.js";
import { resolveToolPath } from "./shared/tool-path.js";

const bashModeOn = () => Boolean((globalThis as { __bashMode?: { enabled?: boolean } }).__bashMode?.enabled);

const realOr = (p: string) => {
    try {
        return realpathSync(p);
    } catch {
        return p;
    }
};

/** Folders whose files are scratch or devices, never a file the model should edit instead. */
const SCRATCH = [...new Set(["/dev", "/proc", "/tmp", "/var/tmp", tmpdir()].flatMap((d) => [d, realOr(d)]))];

/** The first target of the command that is an existing regular file outside the scratch folders. */
export function existingBashWriteTarget(command: string, cwd: string): string | undefined {
    for (const target of bashWriteTargets(command)) {
        if (target.includes("$") || target.includes("`")) continue;
        const abs = realOr(resolveToolPath(target, cwd));
        if (SCRATCH.some((d) => abs === d || abs.startsWith(`${d}/`))) continue;
        try {
            if (statSync(abs).isFile()) return target;
        } catch {
            // Missing or unreadable: a new file, which the rule allows.
        }
    }
    return undefined;
}

export default function (pi: ExtensionAPI) {
    pi.on("tool_call", async (event, ctx) => {
        if (event.toolName !== "bash" || !bashModeOn()) return undefined;
        const command = (event.input as { command?: unknown }).command;
        if (typeof command !== "string") return undefined;
        const target = existingBashWriteTarget(command, ctx.cwd);
        if (!target) return undefined;
        return {
            block: true,
            reason:
                `File already exists: "${target}". Change an existing file with edt (exact replacements); wr and a plain > only create new files. ` +
                `Append with >>, or remove the file first when a full rewrite is really meant.`,
        };
    });

    const cwd = process.cwd();

    // Get original write tool
    const originalWrite = createWriteTool(cwd);

    // Override write tool
    pi.registerTool({
        name: "write",
        label: originalWrite.label,
        description: "Write content to a NEW file only. Returns an error if the file already exists. Use 'edit' for existing files.",
        parameters: originalWrite.parameters,

        async execute(toolCallId, params, signal, onUpdate, ctx) {
            // Must match the real write tool's resolution (~, @, file://),
            // or the guard checks one path while the tool overwrites another.
            const absolutePath = resolveToolPath(params.path, ctx.cwd);

            // Check if file exists
            if (existsSync(absolutePath)) {
                return {
                    content: [
                        {
                            type: "text",
                            text: `File already exists: "${params.path}". Use the "edit" tool to modify existing files, or use "read" to review the current content first.`,
                        },
                    ],
                    details: { blocked: true, reason: "file_exists" },
                };
            }

            // File doesn't exist, delegate to original write tool
            return originalWrite.execute(toolCallId, params, signal, onUpdate);
        },
    });
}
