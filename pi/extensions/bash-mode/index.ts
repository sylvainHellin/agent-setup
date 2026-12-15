/**
 * bash-mode: owns pi's `bash` tool, and offers the bash mode: `pi --bash`, `/bash-mode`, or every new session with
 * `PI_BASH_MODE_DEFAULT=1` unless pi starts with `--normal`. The mode expects the CLIs its prompt block names
 * (./src/prompt.ts) on the PATH.
 *
 * Normal pi (the default, `pi --normal`, `/bash-mode` off, a session from before the default, one kept in memory): `bash` is the
 * built-in with a 300 s default timeout, after which pi kills the process tree and returns the partial output; an
 * explicit `timeout` wins.
 *
 * Bash mode (a new session's default with `PI_BASH_MODE_DEFAULT=1`, `pi --bash` to force it, `/bash-mode` to toggle, restored on resume and
 * fork from a `bash-mode-state` entry, which also records the normal tool set that leaving the mode brings back):
 * - only `bash` and `read` are declared (smart_compact, prune and the hide_declarations gate stay active, and the
 *   gate's prepareLoadout keeps all three out of the request), re-applied before each run in case another extension adds a tool back;
 * - SYSTEM.md's tool bullets give way to the CLI block of ./src/prompt.ts (edt, wr, py, rg, fd, web, doc, rex, agent);
 * - `bash` writes a command's output to a log under $PI_BASH_MODE_LOG_DIR (default /var/tmp/pi-bash-mode/<session>);
 *   past its timeout (default 120 s) the command keeps running and the call returns the partial output, pid and
 *   log; on exit a `bash-mode-job` message (command, exit code, duration, log, last output) starts a turn, queued
 *   as a follow-up when the session is busy. Headless pi (`pi -p`, no UI) holds its settle until running jobs end
 *   and continues with their report, so a print-mode run does not exit and kill them;
 * - results are capped at 8 KB (about 2 KB head, 6 KB tail, local-bash-cap's cut) with the log named in the notice;
 *   local-bash-cap and prefer-read step aside, safe-write extends to `wr` and `>` (see those files);
 * - `session_shutdown` ends the process groups of jobs still running (/new, session switch, quit).
 */
import { existsSync, unlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import {
	createBashToolDefinition,
	DEFAULT_MAX_BYTES,
	DEFAULT_MAX_LINES,
	type ExtensionAPI,
	type ExtensionContext,
	formatSize,
	getAgentDir,
	getShellConfig,
} from "@earendil-works/pi-coding-agent";
import { OOM_FIRST_PREFIX } from "../shared/oom-first.ts";
import { bashModePrompt } from "./src/prompt.ts";
import { cappedLog, endGroup, killGroup, logTail, newLogPath, type ShellConfig, startCommand } from "./src/shell.ts";

const NORMAL_TIMEOUT_SECONDS = 300;
const MODE_TIMEOUT_SECONDS = 120;
const STATE_ENTRY = "bash-mode-state";
const JOB_MESSAGE = "bash-mode-job";
const MODE_TOOLS = ["bash", "read"];
/**
 * Active in the mode but never declared: the hide_declarations gate's prepareLoadout keeps them and itself out of
 * the request, and it only runs while the gate is active.
 */
const HIDDEN_KEPT = ["smart_compact", "prune", "hide_declarations"];
const DEFAULT_LOG_DIR = "/var/tmp/pi-bash-mode";

// Our own full text instead of the built-in's plus a note: shorter, and it
// states the default timeout the built-in does not have. The limits come from
// pi's exported constants, so a change there still reaches the description.
const NORMAL_DESCRIPTION =
	`Run a bash command in the working directory; returns stdout and stderr.` +
	` Output past ${DEFAULT_MAX_LINES} lines or ${formatSize(DEFAULT_MAX_BYTES)} keeps the tail and saves the full text to a temp file.` +
	` Default timeout ${NORMAL_TIMEOUT_SECONDS} s, after which the process tree is killed and the partial output returned;` +
	` pass a larger \`timeout\` for long jobs.`;

const MODE_DESCRIPTION =
	`Run a bash command in the working directory; returns stdout and stderr.` +
	` Output over 8 KB keeps about 2 KB of head and 6 KB of tail and names the log that holds all of it.` +
	` A command still running at its timeout (default ${MODE_TIMEOUT_SECONDS} s, \`timeout\` raises it) goes on in the background:` +
	` the call returns its output so far, pid and log, and a message with its exit code and last output arrives when it ends.`;

type Job = { pid: number; command: string; log: string; startedAt: number };

const g = globalThis as Record<string, unknown>;
const mode = { enabled: false };

if (!g.__piFooterSegments) g.__piFooterSegments = new Map();
(g.__piFooterSegments as Map<string, unknown>).set("bash-mode", (ctx: any) => {
	if (!mode.enabled) return { content: "", visible: false };
	const text = "\u25CF bash mode";
	return { content: ctx.paint ? ctx.paint("modeOn", text) : ctx.theme.fg("accent", text), visible: true };
});

function setEnabled(enabled: boolean): void {
	mode.enabled = enabled;
	g.__bashMode = { enabled };
	const requestRender = g.__piFooterRequestRender;
	if (typeof requestRender === "function") requestRender();
}

function stateEntries(ctx: ExtensionContext): any[] {
	const entries = (ctx.sessionManager?.getEntries?.() ?? []) as any[];
	return entries.filter((e) => e?.type === "custom" && e.customType === STATE_ENTRY);
}

function savedState(ctx: ExtensionContext): boolean | undefined {
	const last = stateEntries(ctx).at(-1);
	return last ? Boolean(last.data?.enabled) : undefined;
}

/**
 * A session the mode starts in without `--bash`: a new one (no message yet) that pi writes to a file. A session from
 * before the default (it has messages) stays as it was, and so does one kept in memory (`--no-session`).
 */
function startsByDefault(ctx: ExtensionContext): boolean {
	const sm = ctx.sessionManager as any;
	if (!sm?.getSessionFile?.()) return false;
	const entries = (sm.getEntries?.() ?? []) as any[];
	return !entries.some((e) => e?.type === "message");
}

/** The normal tool set the latest switch into the mode recorded, which a resume cannot read off the loadout. */
function savedNormalTools(ctx: ExtensionContext): string[] | undefined {
	const tools = stateEntries(ctx).findLast((e) => e.data?.enabled === true)?.data?.tools;
	return Array.isArray(tools) && tools.every((t) => typeof t === "string") ? tools : undefined;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const shortCommand = (c: string) => (c.length > 300 ? `${c.slice(0, 300)}…` : c);

function resolveTimeout(timeout: unknown): number {
	if (timeout === undefined || timeout === null) return MODE_TIMEOUT_SECONDS;
	if (typeof timeout !== "number" || !Number.isFinite(timeout) || timeout <= 0) {
		throw new Error("Invalid timeout: must be a finite number of seconds");
	}
	return timeout;
}

const SESSION_ENV = ["PI_SESSION_ID", "PI_SESSION_FILE", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"];

/**
 * A command's environment as pi's built-in bash builds it (getShellEnv and resolveSpawnContext, which the package
 * does not export): pi's bin folder on PATH, and the PI_* session variables of this session, never the ones a
 * parent pi left in the environment. Each value comes from the tool call's context, else the extension's.
 */
function commandEnv(toolCtx: Partial<ExtensionContext> | undefined, ctx: ExtensionContext): NodeJS.ProcessEnv {
	const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
	const path = process.env[pathKey] ?? "";
	const binDir = join(getAgentDir(), "bin");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		[pathKey]: path.split(delimiter).includes(binDir) ? path : [binDir, path].filter(Boolean).join(delimiter),
	};
	for (const k of SESSION_ENV) delete env[k];
	const sessionManager = toolCtx?.sessionManager ?? ctx.sessionManager;
	const model = toolCtx?.model ?? ctx.model;
	const thinkingLevel = toolCtx?.thinkingLevel ?? ctx.thinkingLevel;
	if (sessionManager) {
		env.PI_SESSION_ID = sessionManager.getSessionId();
		const sessionFile = sessionManager.getSessionFile();
		if (sessionFile) env.PI_SESSION_FILE = sessionFile;
	}
	if (model) {
		env.PI_PROVIDER = model.provider;
		env.PI_MODEL = model.id;
	}
	if (thinkingLevel) env.PI_REASONING_LEVEL = thinkingLevel;
	return env;
}

function jobReport(job: Job, exitCode: number): string {
	return [
		`Background command ended: exit code ${exitCode} after ${seconds(Date.now() - job.startedAt)} (pid ${job.pid}).`,
		`command: ${shortCommand(job.command)}`,
		`log: ${job.log}`,
		"",
		logTail(job.log),
	].join("\n");
}

export default function bashMode(pi: ExtensionAPI) {
	pi.registerFlag("bash", { description: "Start in the bash mode (bash and read only, CLIs for the rest)", type: "boolean", default: false });
	pi.registerFlag("normal", { description: "Start a new session in normal pi even with PI_BASH_MODE_DEFAULT=1", type: "boolean", default: false });

	const jobs = new Map<number, Job>();
	let shuttingDown = false;
	let savedTools: string[] | undefined;
	/** Set while headless pi holds its settle for a job; the next job report goes to it. */
	let settleWaiter: ((report: string | undefined) => void) | undefined;

	const sessionIdOf = (ctx: ExtensionContext) => {
		try {
			return ctx.sessionManager?.getSessionId?.() ?? process.env.PI_SESSION_ID ?? "session";
		} catch {
			return process.env.PI_SESSION_ID ?? "session";
		}
	};

	const applyTools = () => {
		const registered = new Set(pi.getAllTools().map((t) => t.name));
		const want = [...MODE_TOOLS, ...HIDDEN_KEPT].filter((n) => registered.has(n));
		const active = pi.getActiveTools();
		if (active.length !== want.length || want.some((n) => !active.includes(n))) pi.setActiveTools(want);
	};

	/** Every registered tool: normal pi's set when nothing better is known. */
	const registeredNormal = () => pi.getAllTools().map((t) => t.name);

	/** Turns the mode on with `normal` as the set to bring back on leaving. */
	const enterMode = (normal: string[]) => {
		if (!savedTools) savedTools = normal;
		setEnabled(true);
		applyTools();
	};
	const leaveMode = (ctx: ExtensionContext) => {
		setEnabled(false);
		pi.setActiveTools(savedTools ?? savedNormalTools(ctx) ?? registeredNormal());
		savedTools = undefined;
	};

	const onJobExit = (job: Job, exitCode: number) => {
		if (!jobs.delete(job.pid) || shuttingDown) return;
		const report = jobReport(job, exitCode);
		if (settleWaiter) {
			const waiter = settleWaiter;
			settleWaiter = undefined;
			waiter(report);
			return;
		}
		pi.sendMessage(
			{ customType: JOB_MESSAGE, content: report, display: true, details: { pid: job.pid, exitCode, log: job.log } },
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	};

	const registerBash = (ctx: ExtensionContext) => {
		// A command and its children go before pi when its memory scope runs full (shared/oom-first.ts).
		const base = createBashToolDefinition(ctx.cwd, process.platform === "linux" ? { commandPrefix: OOM_FIRST_PREFIX } : undefined);
		if (!mode.enabled) {
			pi.registerTool({
				...base,
				description: NORMAL_DESCRIPTION,
				parameters: {
					...base.parameters,
					properties: {
						...base.parameters.properties,
						timeout: {
							...base.parameters.properties.timeout,
							description: `Timeout in seconds (optional, default ${NORMAL_TIMEOUT_SECONDS})`,
						},
					},
				},
				execute(toolCallId, params, signal, onUpdate, toolCtx) {
					return base.execute(toolCallId, { ...params, timeout: params.timeout ?? NORMAL_TIMEOUT_SECONDS }, signal, onUpdate, toolCtx);
				},
			});
			return;
		}
		pi.registerTool({
			...base,
			description: MODE_DESCRIPTION,
			parameters: {
				...base.parameters,
				properties: {
					...base.parameters.properties,
					timeout: {
						...base.parameters.properties.timeout,
						description: `Seconds before the command goes on in the background (optional, default ${MODE_TIMEOUT_SECONDS})`,
					},
				},
			},
			async execute(_toolCallId, params, signal, onUpdate, toolCtx) {
				const thresholdS = resolveTimeout(params.timeout);
				if (signal?.aborted) throw new Error("aborted");
				const cwd = toolCtx?.cwd ?? ctx.cwd;
				if (!existsSync(cwd)) throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
				const log = newLogPath(process.env.PI_BASH_MODE_LOG_DIR || DEFAULT_LOG_DIR, sessionIdOf(ctx));
				const run = startCommand(params.command, cwd, log, getShellConfig() as ShellConfig, commandEnv(toolCtx, ctx));

				let lastSize = -1;
				const ticker = onUpdate
					? setInterval(() => {
							const { text } = cappedLog(log);
							if (text.length === lastSize) return;
							lastSize = text.length;
							onUpdate({ content: [{ type: "text", text }], details: {} } as any);
						}, 500)
					: undefined;
				let timer: NodeJS.Timeout | undefined;
				let onAbort: (() => void) | undefined;
				const outcome = await new Promise<{ kind: "exit"; code: number } | { kind: "timeout" } | { kind: "abort" }>((resolve, reject) => {
					run.exited.then((code) => resolve({ kind: "exit", code }), reject);
					timer = setTimeout(() => resolve({ kind: "timeout" }), thresholdS * 1000);
					onAbort = () => resolve({ kind: "abort" });
					signal?.addEventListener("abort", onAbort, { once: true });
				}).finally(() => {
					clearTimeout(timer);
					if (ticker) clearInterval(ticker);
					if (onAbort) signal?.removeEventListener("abort", onAbort);
				});

				if (outcome.kind === "abort") {
					killGroup(run.pid, "SIGKILL");
					await run.exited.catch(() => undefined);
					const { text } = cappedLog(log);
					throw new Error(`${text}${text && !text.endsWith("\n") ? "\n" : ""}\nCommand aborted`);
				}

				const { text, cut } = cappedLog(log);
				if (outcome.kind === "exit") {
					if (!cut) {
						try {
							unlinkSync(log);
						} catch {
							// A log already gone is no loss.
						}
					}
					const details = { exitCode: outcome.code, ...(cut ? { fullOutputPath: log } : {}) };
					if (outcome.code !== 0) {
						const sep = text === "" ? "" : text.endsWith("\n") ? "\n" : "\n\n";
						return { content: [{ type: "text", text: `${text}${sep}Command exited with code ${outcome.code}` }], details, isError: true };
					}
					return { content: [{ type: "text", text: text || "(no output)" }], details };
				}

				const job: Job = { pid: run.pid, command: params.command, log, startedAt: run.startedAt };
				jobs.set(job.pid, job);
				run.exited.then((code) => onJobExit(job, code), () => onJobExit(job, -1));
				const sep = text === "" || text.endsWith("\n") ? "" : "\n";
				const status = `[still running after ${thresholdS} s: pid ${run.pid}, log ${log}; a message follows when it ends]`;
				return {
					content: [{ type: "text", text: `${text}${sep}${text ? "\n" : ""}${status}` }],
					details: { background: true, pid: run.pid, fullOutputPath: log },
				};
			},
		});
	};

	pi.on("session_start", async (_event, ctx) => {
		shuttingDown = false;
		const saved = savedState(ctx);
		const flag = pi.getFlag("bash") === true;
		const byDefault = saved === undefined && process.env.PI_BASH_MODE_DEFAULT === "1" && pi.getFlag("normal") !== true && startsByDefault(ctx);
		const on = flag || byDefault || saved === true;
		if (saved === true) {
			// Resume or fork: pi has already restored the mode's loadout from the transcript.
			enterMode(savedNormalTools(ctx) ?? registeredNormal());
		} else if (on) {
			const normal = pi.getActiveTools();
			enterMode(normal);
			pi.appendEntry(STATE_ENTRY, { enabled: true, tools: normal });
		} else if (mode.enabled || savedTools) {
			leaveMode(ctx);
		} else if (saved === false && savedNormalTools(ctx)) {
			// The mode was turned off in an earlier run. If no turn followed, the transcript still declares the mode
			// set and pi restored it, so the recorded normal set comes back on top of what is active.
			setEnabled(false);
			const active = pi.getActiveTools();
			const missing = savedNormalTools(ctx)!.filter((n) => !active.includes(n));
			if (missing.length > 0) pi.setActiveTools([...active, ...missing]);
		} else {
			setEnabled(false);
		}
		registerBash(ctx);
	});

	pi.on("before_agent_start", (event) => {
		if (!mode.enabled) return undefined;
		applyTools();
		return { systemPrompt: bashModePrompt(event.systemPrompt ?? "") };
	});

	pi.on("agent_before_settle", async (event: any, ctx) => {
		if (!mode.enabled || ctx.hasUI || jobs.size === 0 || shuttingDown) return undefined;
		const report = await new Promise<string | undefined>((resolve) => {
			settleWaiter = resolve;
		});
		if (report === undefined) return undefined;
		return {
			entries: [...(event.entries ?? []), { type: "custom_message", customType: JOB_MESSAGE, content: report, display: true }],
			continue: true,
		};
	});

	pi.on("session_shutdown", async () => {
		shuttingDown = true;
		for (const job of jobs.values()) endGroup(job.pid);
		jobs.clear();
		const waiter = settleWaiter;
		settleWaiter = undefined;
		waiter?.(undefined);
	});

	pi.registerCommand("bash-mode", {
		description: "Toggle the bash mode: only bash and read, CLIs for edits, Python, web and subagents. Subcommand: off.",
		handler: async (args: string | undefined, ctx: ExtensionContext) => {
			const sub = (args ?? "").trim().toLowerCase();
			if (sub !== "" && sub !== "off") {
				ctx.ui.notify("Usage: /bash-mode [off]", "info");
				return;
			}
			const on = sub === "" ? !mode.enabled : false;
			if (on) {
				const normal = pi.getActiveTools();
				enterMode(normal);
				pi.appendEntry(STATE_ENTRY, { enabled: true, tools: normal });
			} else {
				leaveMode(ctx);
				pi.appendEntry(STATE_ENTRY, { enabled: false });
			}
			registerBash(ctx);
			ctx.ui.notify(on ? "Bash mode on: bash and read only" : "Bash mode off", "info");
		},
	});
}
