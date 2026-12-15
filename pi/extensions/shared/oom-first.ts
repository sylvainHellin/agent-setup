/**
 * Makes the processes pi starts for its tools (bash commands, the python kernel)
 * the first ones the kernel's OOM killer picks, so pi itself survives when its
 * memory scope (a systemd scope with a memory cap, say) runs full.
 *
 * Inside one cgroup the OOM killer takes the single process with the highest
 * score (resident memory plus oom_score_adj); pi at a few hundred MB often beat
 * a dozen python kernels of 150 MB each and died with all of them. A user can
 * raise a process's oom_score_adj but not lower it below its inherited floor, so
 * the children raise their own score and pi keeps the one it started with.
 * Children of children inherit the raised score. Linux only; elsewhere no-op.
 */

export const CHILD_OOM_SCORE_ADJ = 900;

/** Shell lines that raise the running shell's score; for a bash `commandPrefix`. */
export const OOM_FIRST_PREFIX = `{ echo ${CHILD_OOM_SCORE_ADJ} > /proc/self/oom_score_adj; } 2>/dev/null`;

/** The argv that runs `cmd args` with a raised score: same pid (exec), arguments and exit code. */
export function oomFirst(cmd: string, args: string[], platform: NodeJS.Platform = process.platform): [string, string[]] {
	if (platform !== "linux") return [cmd, args];
	return ["/bin/sh", ["-c", `${OOM_FIRST_PREFIX}; exec "$0" "$@"`, cmd, ...args]];
}
