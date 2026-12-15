// Commands where text after a heredoc-looking line still runs as shell. Each
// must be classified and its steps counted as if heredocs were not recognised;
// `steps` is that count.
const INSTALL = "sudo apt install x";

export const BYPASSES: { name: string; command: string; steps: number }[] = [
	{ name: "opener after a comment and a semicolon", command: `true # ; cat > /tmp/f <<'Y'\n${INSTALL}\nY`, steps: 4 },
	{ name: "opener inside a comment", command: `true # cat > /tmp/f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "writer in a group piped to bash", command: `{\ntee /tmp/f <<'Y'\n${INSTALL}\nY\n} | bash`, steps: 5 },
	{ name: "line continuation into a pipe", command: `tee /tmp/f <<'Y' \\\n| bash\n${INSTALL}\nY`, steps: 3 },
	{ name: "unparsed heredoc before a writer", command: `bash <<\\X; cat > /tmp/f <<'Y'\n${INSTALL}\nX\ndata\nY`, steps: 6 },
	{ name: "split delimiter before a writer", command: `bash <<E'O'F; cat > /tmp/f <<'Y'\nE\n${INSTALL}\nEOF\nY`, steps: 6 },
	{ name: "quote spanning lines", command: `echo "\ncat > /tmp/f <<'Y'\n"\n${INSTALL}\nY`, steps: 3 },
	{ name: "unquoted delimiter expands the body", command: `cat > /tmp/f <<Y\n$\\\n(${INSTALL})\nY`, steps: 3 },
	{ name: "command after the terminator", command: `edt f <<'E'\nnotes\nE\n${INSTALL}`, steps: 4 },
	{ name: "chain on the terminator line", command: `edt f <<'E'\n${INSTALL}\nE && true`, steps: 4 },
	{ name: "second terminator line", command: `cat > /tmp/f <<'E'\nx\nE\nE\n${INSTALL}`, steps: 5 },
	{ name: "tee into process substitution", command: `tee >(bash) <<'E'\n${INSTALL}\nE`, steps: 3 },
	{ name: "here-string into bash", command: `bash <<< '${INSTALL}'`, steps: 1 },
	{ name: "here-string then lines", command: `cat > /tmp/f <<<'x'\n${INSTALL}\nx`, steps: 3 },
	// A `cd` before the writer qualifies only as `cd <one literal argument> &&`.
	{ name: "cd into a command substitution", command: `cd $(bash) && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd into backticks", command: `cd \`bash\` && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd then a second command", command: `cd x; bash && edt f <<'Y'\n${INSTALL}\nY`, steps: 5 },
	{ name: "cd with a redirect", command: `cd x </dev/stdin && wr f <<'Y'\n${INSTALL}\nY`, steps: 4 },
	{ name: "cd with two arguments", command: `cd x y && edt f <<'Y'\n${INSTALL}\nY`, steps: 4 },
	{ name: "cd or-chained into bash", command: `cd x || bash && edt f <<'Y'\n${INSTALL}\nY`, steps: 5 },
	{ name: "cd sent to the background", command: `cd x & edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd piped into bash", command: `cd x | bash && edt f <<'Y'\n${INSTALL}\nY`, steps: 4 },
	{ name: "two cds before the writer", command: `cd x && cd y && edt f <<'Y'\n${INSTALL}\nY`, steps: 4 },
	{ name: "cd before a command after the terminator", command: `cd x && wr f <<'Y'\nnotes\nY\n${INSTALL}`, steps: 4 },
	// The `cd` argument must be a literal directory: no glob, brace, option or history expansion.
	{ name: "cd into a star glob", command: `cd */ && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd into a question-mark glob", command: `cd x? && wr f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd into a bracket glob", command: `cd [x] && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd into a quoted glob", command: `cd "x*" && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd into a brace expansion", command: `cd {a,b} && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd with only an option", command: `cd -P && wr f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd to the previous directory", command: `cd - && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd with a quoted option", command: `cd '-P' && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd with history expansion", command: `cd !x && edt f <<'Y'\n${INSTALL}\nY`, steps: 3 },
	{ name: "cd to another user's home", command: `cd ~root && wr f <<'Y'\n${INSTALL}\nY`, steps: 3 },
];
