import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalProblem, countSteps, splitExplanation } from "../command-explanation.ts";
import { BYPASSES } from "./heredoc-bypasses.ts";

test("leading comment lines become the explanation, the rest is the body", () => {
	assert.deepEqual(splitExplanation("# remove the stale build tree before the rebuild\nrm -rf build"), {
		explanation: "remove the stale build tree before the rebuild",
		body: "rm -rf build",
	});
	assert.deepEqual(splitExplanation("rm -rf build"), { explanation: "", body: "rm -rf build" });
	assert.deepEqual(splitExplanation("\n  # first\n# second\n\nrm -rf build\n# trailing"), {
		explanation: "first second",
		body: "rm -rf build\n# trailing",
	});
});

test("a leading cd and pipes do not count as steps, chains and lines do", () => {
	assert.equal(countSteps("rm -rf build"), 1);
	assert.equal(countSteps("cd ~/code/x && rm -rf node_modules"), 1);
	assert.equal(countSteps("find . -name '*.pyc' | xargs rm -f"), 1);
	assert.equal(countSteps("find . -name x -exec rm {} \\;"), 1);
	assert.equal(countSteps("uv run pytest 2>&1 | tail -2"), 1);
	assert.equal(countSteps("rm -rf a && pnpm install"), 2);
	assert.equal(countSteps("cd x && rm -rf a; rm -rf b || true"), 3);
	assert.equal(countSteps("rm -rf a\nrm -rf b"), 2);
	assert.equal(countSteps("rm -rf \\\n  a b"), 1);
});

test("separators inside quotes are not steps", () => {
	assert.equal(countSteps(`git push --force-with-lease -o 'note=a; b && c'`), 1);
	assert.equal(countSteps(`rsync -a --delete "src/a;b" dst/`), 1);
});

test("an explained single step passes", () => {
	assert.equal(approvalProblem("# drop the stale build tree before the rebuild\nrm -rf build"), undefined);
	assert.equal(approvalProblem("# add polars for the parquet export\ncd ~/code/x && uv add polars"), undefined);
});

test("a missing or one-word explanation is refused", () => {
	assert.match(approvalProblem("rm -rf build") ?? "", /explanation/i);
	assert.match(approvalProblem("# cleanup\nrm -rf build") ?? "", /explanation/i);
});

test("a long explanation is refused", () => {
	const long = `# ${"word ".repeat(40)}\nrm -rf build`;
	assert.match(approvalProblem(long) ?? "", /explanation/i);
});

test("a chain or an overlong command is refused with the reason", () => {
	const chained = approvalProblem("# rebuild from scratch\nrm -rf build && make && make install");
	assert.match(chained ?? "", /3 steps/);
	const longCmd = `# remove the old result folders\nrm -rf ${"/var/tmp/ocdi-bench/results/run-2026-11-18 ".repeat(5)}`;
	assert.match(approvalProblem(longCmd) ?? "", /characters/);
});

test("both problems are reported at once", () => {
	const reason = approvalProblem("rm -rf build && make") ?? "";
	assert.match(reason, /explanation/i);
	assert.match(reason, /2 steps/);
});

test("a whole command that only writes a quoted heredoc to a file is one step", () => {
	const edit = [
		"edt ~/docs/x.md <<'EOF'",
		"<<<<<<< SEARCH",
		"sudo apt install -y rclone",
		"=======",
		"gh release download -R rclone/rclone -p '*linux-amd64.zip'",
		">>>>>>> REPLACE",
		"EOF",
	].join("\n");
	assert.equal(countSteps(edit), 1);
	assert.equal(approvalProblem(`# Fix a stale install line in the vault note\n${edit}`), undefined);
	assert.equal(countSteps("cat > f <<\"EOF\"\na; b && c\nit's\nEOF"), 1);
});

test("a lone cd before an edt or wr heredoc write is one step", () => {
	const edit = "cd ~/docs && edt x.md <<'EOF'\n<<<<<<< SEARCH\na; b && c\n=======\nd\n>>>>>>> REPLACE\nEOF";
	assert.equal(countSteps(edit), 1);
	assert.equal(approvalProblem(`# Fix a stale install line in the vault note\n${edit}`), undefined);
});

// Each cause of too many steps gets its own fix; "chains" names only && || ;.
test("the step refusal names its cause", () => {
	const chain = approvalProblem("# rebuild from scratch\nrm -rf build && make && make install") ?? "";
	assert.match(chain, /chains 3 steps with `&&`, `\|\|` or `;`/);

	const lines = approvalProblem("# drop both stale build trees\nrm -rf a\nrm -rf b") ?? "";
	assert.match(lines, /runs 2 lines/);
	assert.doesNotMatch(lines, /chains|heredoc/);

	// `<<` outside a heredoc operator: a here-string, a comment, an arithmetic shift.
	for (const [body, cause] of [
		["sudo apt install x <<<'text' && printf done", /chains 2 steps/],
		["cat <<< x && rm -rf a && rm -rf b", /chains 3 steps/],
		["bash <<< 'y'\nrm -rf a", /runs 2 lines/],
		["rm -rf build && make # see <<notes", /chains 2 steps/],
		["rm -rf a\n# the <<old layout\nrm -rf b", /runs 3 lines/],
		["sudo apt install x && printf '%s' $((1 << 2))", /chains 2 steps/],
		["rm -rf a && (( n = 1<<3 ))", /chains 2 steps/],
	] as const) {
		const reason = approvalProblem(`# clean up the old trees\n${body}`) ?? "";
		assert.match(reason, cause, body);
		assert.doesNotMatch(reason, /heredoc/, body);
	}

	for (const body of [
		"bash <<'EOF'\nrm -rf /srv\nEOF",
		"cd /tmp && tee f <<'EOF'\nrm -rf /srv\nEOF",
		"edt f <<'E' && rm -rf /srv\nnotes\nE",
		"cat > /tmp/f.ts <<'EOF'\nconst x = 1;\nEOF\nnode /tmp/f.ts",
	]) {
		const reason = approvalProblem(`# write the file and run it once\n${body}`) ?? "";
		assert.match(reason, /heredoc that is not a lone file write/, body);
		assert.doesNotMatch(reason, /chains|runs \d+ lines/, body);
	}
});

test("any other heredoc counts every line, as a plain command does", () => {
	assert.equal(countSteps("cat <<-EOF > f\n\ta\n\tb\n\tEOF"), 4);
	assert.equal(countSteps("edt f <<'E' && sudo apt install x\na\nb\nE"), 5);
	assert.equal(countSteps("rm -rf a\nbash <<EOF\nx\ny\nEOF\nrm -rf b"), 6);
	assert.equal(countSteps("bash <<'EOF'\nx\ny"), 3);
	for (const { name, command, steps } of BYPASSES) {
		assert.equal(countSteps(command), steps, name);
	}
});
