/**
 * Running one command for the bash mode: its stdout and stderr go straight into a log file, so the output stays
 * complete, needs no pipe kept open by pi, and keeps flowing after the call has returned and the command went on
 * in the background. The command runs in its own process group, which a kill ends together with its children.
 */
import { spawn } from "node:child_process";
import { OOM_FIRST_PREFIX } from "../../shared/oom-first.ts";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { capText } from "../../local-bash-cap/src/cap.ts";

export const CAP_REASON = "bash mode";
/** Files above this size are read as head and tail only, never whole. */
const WHOLE_READ_MAX = 32 * 1024 * 1024;

export interface ShellConfig {
	shell: string;
	args: string[];
	commandTransport?: "argv" | "stdin" | "env";
}

export interface Started {
	pid: number;
	log: string;
	startedAt: number;
	/** Resolves with the exit code once the shell exits; a signal gives 128 + its number. */
	exited: Promise<number>;
}

let counter = 0;

/** A new log path under the session's folder (created 0700). */
export function newLogPath(base: string, sessionId: string): string {
	const dir = join(base, sessionId.replace(/[^\w.-]/g, "_") || "session");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	counter = (counter + 1) % 1e6;
	return join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}-${counter}.log`);
}

export function startCommand(command: string, cwd: string, log: string, shell: ShellConfig, env: NodeJS.ProcessEnv): Started {
	// The command and its children go before pi when its memory scope runs full (shared/oom-first.ts).
	if (process.platform === "linux") command = `${OOM_FIRST_PREFIX}\n${command}`;
	const fd = openSync(log, "w", 0o600);
	const transport = shell.commandTransport ?? "argv";
	let child;
	try {
		child = spawn(shell.shell, transport === "argv" ? [...shell.args, command] : shell.args, {
			cwd,
			detached: true,
			env: transport === "env" ? { ...env, PI_BASH_COMMAND: command } : env,
			stdio: [transport === "stdin" ? "pipe" : "ignore", fd, fd],
		});
	} finally {
		closeSync(fd);
	}
	if (transport === "stdin") {
		child.stdin?.on("error", () => {});
		child.stdin?.end(command);
	}
	const exited = new Promise<number>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, signal) => {
			if (code !== null) resolve(code);
			else resolve(128 + ((signal && constants.signals[signal]) || 0));
		});
	});
	if (!child.pid) {
		// The spawn error (ENOENT, EAGAIN, ENOMEM) still rejects `exited`, which no caller gets to see: left
		// unhandled, that rejection would end pi.
		exited.catch(() => {});
		throw new Error(`Could not start ${shell.shell}`);
	}
	return { pid: child.pid, log, startedAt: Date.now(), exited };
}

/** Sends `signal` to the command's process group; true when it reached something. */
export function killGroup(pid: number, signal: NodeJS.Signals = "SIGTERM"): boolean {
	try {
		process.kill(-pid, signal);
		return true;
	} catch {
		try {
			process.kill(pid, signal);
			return true;
		} catch {
			return false;
		}
	}
}

/** TERM now, KILL after `graceMs` for whatever ignored it. */
export function endGroup(pid: number, graceMs = 1500): void {
	if (!killGroup(pid, "SIGTERM")) return;
	setTimeout(() => killGroup(pid, "SIGKILL"), graceMs).unref();
}

function readRange(path: string, from: number, length: number): string {
	const fd = openSync(path, "r");
	try {
		const buf = Buffer.alloc(length);
		const n = readSync(fd, buf, 0, length, from);
		return buf.subarray(0, n).toString("utf8");
	} finally {
		closeSync(fd);
	}
}

const sizeOf = (path: string) => {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
};

/** The log as the model sees it: whole when it fits in 8 KB, else head and tail around a notice naming the file. */
export function cappedLog(path: string): { text: string; cut: boolean } {
	const size = sizeOf(path);
	if (size > WHOLE_READ_MAX) {
		const head = readRange(path, 0, 2048);
		const tail = readRange(path, size - 6000, 6000);
		const h = head.slice(0, head.lastIndexOf("\n") + 1) || head;
		const t = tail.slice(tail.indexOf("\n") + 1) || tail;
		const cutMb = ((size - Buffer.byteLength(h) - Buffer.byteLength(t)) / 1048576).toFixed(1);
		return { text: `${h}[… ${cutMb} MB cut from the middle (${CAP_REASON}, 8 KB cap); full output: ${path}]\n${t}`, cut: true };
	}
	const text = size ? readFileSync(path, "utf8") : "";
	const capped = capText(text, { fullOutputPath: path, reason: CAP_REASON });
	return capped === undefined ? { text, cut: false } : { text: capped, cut: true };
}

/** About the last `bytes` of the log from a line start, marked when earlier output was left out. */
export function logTail(path: string, bytes = 4096): string {
	const size = sizeOf(path);
	if (size <= bytes) return size ? readFileSync(path, "utf8") : "";
	const raw = readRange(path, size - bytes, bytes);
	const nl = raw.indexOf("\n");
	return `[… earlier output in the log]\n${nl !== -1 && nl < bytes / 2 ? raw.slice(nl + 1) : raw}`;
}
