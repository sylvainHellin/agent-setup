/**
 * Tunables and the bus contract of the automatic prune (src/auto.ts), kept
 * free of imports so smart-compact can read them without compiling the
 * transform. Values from the plan of 21 Nov 2026; tune them after the trial.
 */

import { homedir } from "node:os";
import { join } from "node:path";

/** Context estimate above which the automatic prune is considered (smart-compact's boundary); local models use LOCAL_AUTO_PRUNE_THRESHOLDS. */
export const AUTO_PRUNE_START_TOKENS = 120_000;
/** At or above this, prune without waiting for a seam; pi's native compaction sits near 184k. */
export const AUTO_PRUNE_CEILING_TOKENS = 160_000;
/** A prune that leaves more than this recovered less than half: smart-compact asks for a handoff. */
export const AUTO_PRUNE_FALLBACK_TOKENS = 60_000;
/** The most recent tokens of the branch that every automatic prune leaves whole. */
export const AUTO_PRUNE_TAIL_TOKENS = 20_000;
/** Anthropic's prompt cache lives 5 minutes by default; past this gap the next request rewrites it all. */
export const AUTO_PRUNE_COLD_MS = 300_000;
/**
 * A prune that saves less than this is skipped (and reported as no gain):
 * it would rewrite the cache from its first change for almost nothing, and it
 * keeps a context whose tail alone sits above the start from re-pruning every step.
 */
export const AUTO_PRUNE_MIN_GAIN_TOKENS = 10_000;
/** The start, ceiling and tail one session's automatic prune works with. */
export interface AutoPruneThresholds {
	startTokens: number;
	ceilingTokens: number;
	tailTokens: number;
}

/**
 * Providers that run the model on this machine. Their cost is prefill time:
 * oMLX on an Apple silicon laptop reads about 25k uncached tokens a minute. It caches prompt
 * prefixes in RAM and on SSD, so a turn re-reads only what follows the cached
 * prefix; a prune rewrites the context from its cut onward, which throws away
 * the cache after the cut, and the next request re-reads everything after it.
 * pi's native compaction on their 131k windows fires near 114.7k
 * (contextWindow minus reserveTokens 16384), before the default start.
 */
export const LOCAL_PROVIDERS: ReadonlySet<string> = new Set(["omlx"]);

/**
 * Local thresholds: start 80k; the ceiling at 100k stays about 15k under
 * native compaction, room for one more step; the tail keeps the default's
 * share of the start (20k of 120k, about 1/6).
 */
export const LOCAL_AUTO_PRUNE_THRESHOLDS: AutoPruneThresholds = {
	startTokens: 80_000,
	ceilingTokens: 100_000,
	tailTokens: 14_000,
};

/** The thresholds for the session's model: the local set for a LOCAL_PROVIDERS model, the defaults otherwise. */
export function autoPruneThresholds(model: { provider?: string; contextWindow?: number } | undefined | null): AutoPruneThresholds {
	if (model?.provider && LOCAL_PROVIDERS.has(model.provider)) return { ...LOCAL_AUTO_PRUNE_THRESHOLDS };
	return { startTokens: AUTO_PRUNE_START_TOKENS, ceilingTokens: AUTO_PRUNE_CEILING_TOKENS, tailTokens: AUTO_PRUNE_TAIL_TOKENS };
}

/** "Text without edits" counts as a seam from this many chars of text (signal S3 of the research). */
export const AUTO_PRUNE_SEAM_TEXT_CHARS = 80;
/** Billed tokens per visible thinking char, measured over the logged sessions. */
export const THINKING_TOKENS_PER_CHAR = 0.57;
/** pi.events channel: prune announces itself ("active") and each outcome ("pruned", "no-gain"). */
export const AUTO_PRUNE_EVENT = "prune:auto";

/** `PI_AUTO_PRUNE=0` turns the automatic prune off (the tool, `/prune` and the advisory stay). */
export function autoPruneEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
	return env.PI_AUTO_PRUNE !== "0";
}

/** Where each automatic prune appends one JSON line; `PI_AUTO_PRUNE_LOG` overrides it for tests. */
export function autoPruneLogPath(env: NodeJS.ProcessEnv = process.env): string {
	return env.PI_AUTO_PRUNE_LOG || join(homedir(), ".pi", "agent", "auto-prune.log.jsonl");
}

export type AutoTrigger = "cold" | "seam" | "ceiling";
export type Seam = "user-message" | "turn-end" | "commit" | "tests" | "text";

/** What smart-compact receives on AUTO_PRUNE_EVENT. */
export type AutoPruneEvent =
	| { type: "active"; sessionId: string }
	| { type: "pruned"; sessionId: string; trigger: AutoTrigger; tokensBefore: number | null; tokensEstimate: number }
	| { type: "no-gain"; sessionId: string; trigger: AutoTrigger; tokensBefore: number | null; reason: string };
