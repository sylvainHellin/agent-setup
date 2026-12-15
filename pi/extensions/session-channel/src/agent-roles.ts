/**
 * Role files for the `agent` CLI: the `<role>.md` files in `~/.pi/agent/agents/` (a project's
 * `.pi/agents/` first), turned into the argv of a separate pi process.
 * Frontmatter is authoritative for model, thinking and tools; the body is the role's prompt, appended to
 * pi's own prompt with `prompt_mode: append` (worker) and replacing it otherwise.
 * `max_turns` and `exclude_extensions` have no pi flag and are not applied.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Role {
	name: string;
	model?: string;
	thinking?: string;
	/** pi tool names (`ext:builtin:codemode` becomes `codemode`). */
	tools: string[];
	promptMode: "append" | "replace";
	skills: boolean;
	body: string;
}

/** Roles that do not count toward the limit of heavy children: read-only and short. */
export const LIGHT_ROLES = new Set(["scout", "researcher", "recall"]);
export const MAX_HEAVY = 3;

/** A role's `tools:` entry as a pi `--tools` name: `ext:python-repl/python` is `python`. */
export function toolName(entry: string): string {
	const t = entry.trim();
	if (!t.startsWith("ext:")) return t;
	return t.slice(4).split(/[/:]/).pop() ?? t;
}

/** The role in a `<role>.md` text, or why it is not one. */
export function parseRole(text: string, name: string): Role | string {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
	if (!m) return `${name}.md has no frontmatter`;
	const fm: Record<string, string> = {};
	for (const line of m[1].split(/\r?\n/)) {
		const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
		if (kv) fm[kv[1]] = kv[2].trim().replace(/^(["'])(.*)\1$/, "$2");
	}
	const tools = (fm.tools ?? "")
		.split(",")
		.map(toolName)
		.filter(Boolean);
	return {
		name,
		...(fm.model ? { model: fm.model } : {}),
		...(fm.thinking ? { thinking: fm.thinking } : {}),
		tools,
		promptMode: fm.prompt_mode === "append" ? "append" : "replace",
		skills: fm.skills !== "false",
		body: m[2].trim(),
	};
}

/** Where role files live, most specific first: the project's `.pi/agents/`, then pi's agent dir. */
export function roleDirs(cwd: string, env: NodeJS.ProcessEnv = process.env): string[] {
	if (env.AGENT_ROLES_DIR) return [env.AGENT_ROLES_DIR];
	return [join(cwd, ".pi", "agents"), join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "agents")];
}

export function listRoles(dirs: string[]): string[] {
	const names = new Set<string>();
	for (const d of dirs) {
		try {
			for (const n of readdirSync(d)) if (n.endsWith(".md")) names.add(n.slice(0, -3));
		} catch {
			// no such dir
		}
	}
	return [...names].sort();
}

export function loadRole(dirs: string[], name: string): Role | string {
	if (!/^[a-z0-9][a-z0-9_-]*$/i.test(name)) return `"${name}" is not a role name`;
	for (const d of dirs) {
		const path = join(d, `${name}.md`);
		if (!existsSync(path)) continue;
		return parseRole(readFileSync(path, "utf-8"), name);
	}
	const known = listRoles(dirs);
	return `no role "${name}"; known roles: ${known.length ? known.join(", ") : "none"}`;
}

export interface ChildArgs {
	model?: string;
	thinking?: string;
	interactive: boolean;
	sessionId: string;
	/** File holding the role's body. */
	bodyFile: string;
	/** File holding the CLI's context block for the child. */
	contextFile: string;
	task: string;
}

/** pi's argv for one child. */
export function piArgs(role: Role, a: ChildArgs): string[] {
	const out: string[] = [];
	if (!a.interactive) out.push("-p");
	const model = a.model ?? role.model;
	const thinking = a.thinking ?? role.thinking;
	if (model) out.push("--model", model);
	if (thinking) out.push("--thinking", thinking);
	if (role.tools.length) out.push("--tools", role.tools.join(","));
	if (!role.skills) out.push("--no-skills");
	if (role.body) out.push(role.promptMode === "append" ? "--append-system-prompt" : "--system-prompt", a.bodyFile);
	out.push("--append-system-prompt", a.contextFile);
	out.push("--session-id", a.sessionId);
	out.push("--", promptOf(a.task));
	return out;
}

/** The task as pi's prompt argument: pi reads an argument starting with @ as a file, even after `--`. */
function promptOf(task: string): string {
	return task.startsWith("@") ? `Task:\n${task}` : task;
}
