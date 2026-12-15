/**
 * Dangerous command explanation
 *
 * A bash command that needs the user's approval opens with one comment line
 * saying what it does and why, and does one thing: the approval prompt shows
 * that line above the command, so they can judge it without reading the shell.
 * `guardrails.ts` refuses a gated command before prompting when
 * `approvalProblem()` returns a reason, and the reason tells the agent how to
 * fix it. Too many steps has three causes, each with its own reason: a heredoc
 * that is not a lone file write (its body lines count), several lines, or a
 * line chained with `&&`, `||` or `;`.
 */

import { heredocWriteOpener } from "./guardrail-rules.ts";

// One step after an optional leading `cd <dir> &&`; pipes stay inside a step.
export const MAX_STEPS = 1;
// The command text after the explanation, short enough to read at a glance.
export const MAX_BODY_CHARS = 200;
export const MIN_EXPLANATION_WORDS = 3;
export const MAX_EXPLANATION_CHARS = 160;

export interface ExplainedCommand {
	explanation: string;
	body: string;
}

// Leading blank and `#` lines form the explanation; the first other line
// starts the body. The shell ignores those lines, so matching the guard
// patterns on the body alone is safe.
export function splitExplanation(command: string): ExplainedCommand {
	const lines = command.split("\n");
	const comments: string[] = [];
	let i = 0;
	for (; i < lines.length; i++) {
		const line = lines[i].trim();
		if (line === "") continue;
		if (!line.startsWith("#")) break;
		const text = line.replace(/^#+\s*/, "").trim();
		if (text) comments.push(text);
	}
	return { explanation: comments.join(" "), body: lines.slice(i).join("\n").trim() };
}

// Counts the commands a body chains with `&&`, `||`, `;` or new lines.
// Quoted text, escaped characters and line continuations do not split, and a
// lone file write from a quoted heredoc (`heredocWriteOpener`) is one step.
export function countSteps(body: string): number {
	if (heredocWriteOpener(body) !== undefined) return 1;
	return stepParts(shellOnly(body)).length;
}

// The body with continuations joined and escaped or quoted text blanked, so
// only the shell's own separators and redirections are left to find.
function shellOnly(body: string): string {
	let text = body.replace(/\\\n/g, " ");
	text = text.replace(/\\./g, "_");
	text = text.replace(/'[^']*'/g, "''").replace(/"[^"]*"/g, '""');
	return text.replace(/^\s*cd\s+\S+\s*&&/, "");
}

function stepParts(text: string): string[] {
	return text.split(/&&|\|\||;|\n/).filter((part) => part.trim() !== "");
}

// Whether `shellOnly` text has a heredoc operator: `<<` or `<<-`, not a
// here-string `<<<`, a shift in `$(( ))` or `(( ))`, or text in a comment.
// It only picks the refusal's wording; the step count does not depend on it.
function hasHeredoc(text: string): boolean {
	const code = text
		.replace(/\$?\(\([^]*?\)\)/g, "_")
		.replace(/(^|[\s;&|()])#.*$/gm, "$1");
	return /(?<!<)<<(?!<)/.test(code);
}

// Why a body has more than one step, in the words of its fix: a heredoc that
// is not a lone write counts its body lines, a multi-line command its lines,
// and one line its `&&`, `||` and `;`.
function stepsProblem(body: string, steps: number): string {
	const text = shellOnly(body);
	if (hasHeredoc(text)) {
		return (
			`The command has a heredoc that is not a lone file write, so its lines count as ${steps} steps: ` +
			"write the file in its own call (`edt`, `wr <path> <<'EOF'` or `cat > <path> <<'EOF'`, quoted delimiter, nothing after the closing line) " +
			"and run the step that needs approval as a separate call."
		);
	}
	const lines = text.split("\n").filter((line) => line.trim() !== "").length;
	if (lines > 1) {
		return `The command runs ${lines} lines: send the line that needs approval as a one-line call and the other lines as separate calls.`;
	}
	return (
		`The command chains ${steps} steps with \`&&\`, \`||\` or \`;\`: run the step that needs approval as its own call ` +
		"(a leading `cd <dir> &&` is fine) and the other steps as separate calls."
	);
}

// Undefined when the command can go to the approval prompt as it is,
// otherwise the reason handed back to the agent.
export function approvalProblem(command: string): string | undefined {
	const { explanation, body } = splitExplanation(command);
	const problems: string[] = [];
	const words = explanation.split(/\s+/).filter(Boolean).length;
	if (words < MIN_EXPLANATION_WORDS) {
		problems.push(
			"The dangerous command explanation is missing: start the command with one line " +
				"`# <what it does and why, in plain words>`, which the approval prompt shows the user above the command.",
		);
	} else if (explanation.length > MAX_EXPLANATION_CHARS) {
		problems.push(
			`The dangerous command explanation runs to ${explanation.length} characters: ` +
				`keep it to one line of at most ${MAX_EXPLANATION_CHARS}.`,
		);
	}
	const steps = countSteps(body);
	if (steps > MAX_STEPS) {
		problems.push(stepsProblem(body, steps));
	} else if (body.length > MAX_BODY_CHARS) {
		problems.push(
			`The command runs to ${body.length} characters: split it into calls of at most ${MAX_BODY_CHARS}, ` +
				"each with its own explanation line.",
		);
	}
	if (problems.length === 0) return undefined;
	return `Not sent for approval. ${problems.join(" ")} Then run it again.`;
}
