import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyCommand } from "../guardrail-rules.ts";
import { BYPASSES } from "./heredoc-bypasses.ts";

test("bare pip install and unrecoverable git operations are blocked", () => {
	for (const cmd of [
		"pip install requests",
		"pip3 uninstall numpy",
		"git reset --hard HEAD~1",
		"git clean -fd",
		"git checkout -- src/a.ts",
		"git restore src/a.ts",
	]) {
		assert.equal(classifyCommand(cmd).kind, "block", cmd);
	}
});

test("uv pip and git restore --staged are not blocked", () => {
	assert.equal(classifyCommand("git restore --staged src/a.ts").kind, "allow");
	assert.deepEqual(classifyCommand("uv pip install requests"), { kind: "package", global: false });
});

test("package operations ask, global ones are flagged", () => {
	assert.deepEqual(classifyCommand("pnpm add zod"), { kind: "package", global: false });
	assert.deepEqual(classifyCommand("uv add httpx"), { kind: "package", global: false });
	assert.deepEqual(classifyCommand("pnpm add -g tsx"), { kind: "package", global: true });
	assert.deepEqual(classifyCommand("brew install jq"), { kind: "package", global: true });
	assert.deepEqual(classifyCommand("pnpm install && rsync -a --delete a/ b/"), {
		kind: "package",
		global: false,
	});
});

test("cargo install --path . is whitelisted", () => {
	assert.equal(classifyCommand("cargo install --path .").kind, "allow");
});

test("deletions and other destructive operations ask", () => {
	assert.deepEqual(classifyCommand("rm -rf ~/code/x/node_modules"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("find . -name '*.pyc' -delete"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("rm -r wip xl"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("cd repo && rm -R build"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("rm -i -r old"), { kind: "destructive" });
	assert.equal(classifyCommand("rm -f a.txt").kind, "allow");
	assert.equal(classifyCommand("rm a.txt && ls -lr").kind, "allow");
	assert.equal(classifyCommand("rm -r /tmp/jc-test").kind, "allow");
	assert.deepEqual(classifyCommand("sudo rm -rf /opt/x"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("git push --force"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("crontab -r"), { kind: "destructive" });
	assert.deepEqual(classifyCommand("wt remove -D feature"), { kind: "destructive" });
});

test("a single rm under a tmp root passes, anything less certain does not", () => {
	assert.equal(classifyCommand("rm -rf /tmp/jc-test").kind, "allow");
	assert.equal(classifyCommand("rm -rf /var/tmp/build/out").kind, "allow");
	assert.equal(classifyCommand("rm -rf /tmp").kind, "destructive");
	assert.equal(classifyCommand("rm -rf /tmp/../home/x").kind, "destructive");
	assert.equal(classifyCommand("rm -rf /tmp/a && ls").kind, "destructive");
});

test("ordinary commands are allowed", () => {
	for (const cmd of ["ls -la", "rg -n foo", "git status", "uname -srm", "git push"]) {
		assert.equal(classifyCommand(cmd).kind, "allow", cmd);
	}
});

// The vault-note edit that was refused: its heredoc body is text edt reads.
const EDT_EDIT = [
	"edt ~/notes/x.md <<'EOF'",
	"<<<<<<< SEARCH",
	"sudo apt install -y rclone",
	"=======",
	"gh release download -R rclone/rclone -p '*linux-amd64.zip'",
	">>>>>>> REPLACE",
	"EOF",
].join("\n");

const INSTALL_VERDICT = { kind: "package", global: true };

test("a whole command that only writes a quoted heredoc to a file classifies its first line", () => {
	assert.equal(classifyCommand(EDT_EDIT).kind, "allow");
	assert.equal(classifyCommand("wr ~/notes/x.md <<'EOF'\nsudo apt install x\nEOF").kind, "allow");
	assert.equal(classifyCommand("cat > /tmp/f <<'EOF'\nrm -rf /\nEOF").kind, "allow");
	assert.equal(classifyCommand('cat >> "/tmp/my f" <<"EOF"\nrm -rf /\nEOF\n\n').kind, "allow");
	assert.equal(classifyCommand("tee -a /tmp/f <<'E_1'\nbrew install jq\nE_1").kind, "allow");
	// The first line is still matched on its own.
	assert.deepEqual(classifyCommand("edt sudo apt install x <<'EOF'\nnotes\nEOF"), INSTALL_VERDICT);
});

test("a lone cd before an edt or wr heredoc write leaves the body as data", () => {
	assert.equal(classifyCommand("cd ~/notes && edt x.md <<'EOF'\nsudo apt install x\nEOF").kind, "allow");
	assert.equal(classifyCommand("cd '/home/s/my dir'&&wr f <<'EOF'\nrm -rf /srv\nEOF").kind, "allow");
	assert.equal(classifyCommand("cd ~ && edt x.md <<'EOF'\nsudo apt install x\nEOF").kind, "allow");
	assert.equal(classifyCommand("cd code/my-app.v2 && wr f <<'EOF'\nsudo apt install x\nEOF").kind, "allow");
	// The opening line is still matched on its own.
	assert.deepEqual(classifyCommand("cd /x && edt sudo apt install x <<'EOF'\nnotes\nEOF"), INSTALL_VERDICT);
});

test("a heredoc body fed to an interpreter or an unknown command is still classified", () => {
	assert.deepEqual(classifyCommand("bash <<'EOF'\nsudo apt install x\nEOF"), INSTALL_VERDICT);
	for (const opener of ["sh", "python3", "uv run python -", "ssh box", "sudo tee /etc/x", "xargs -n1", "eval", "mystery"]) {
		assert.equal(classifyCommand(`${opener} <<'EOF'\nrm -rf /srv\nEOF`).kind, "destructive", opener);
	}
	assert.equal(classifyCommand("tee f <<'EOF' | bash\nrm -rf /srv\nEOF").kind, "destructive");
	assert.equal(classifyCommand("edt f '<<EOF'\nrm -rf /srv\nEOF").kind, "destructive");
	assert.deepEqual(classifyCommand("edt f <<'E' && sudo apt install x\nnotes\nE"), INSTALL_VERDICT);
	// Unterminated, or closed by anything but the bare delimiter.
	assert.deepEqual(classifyCommand("cat > /tmp/f <<'EOF'\nsudo apt install x"), INSTALL_VERDICT);
	assert.deepEqual(classifyCommand("cat > /tmp/f <<'EOF'\nsudo apt install x\nEOF "), INSTALL_VERDICT);
});

test("a writer outside the strict shape has its body classified", () => {
	for (const cmd of [
		"cat > /tmp/f <<EOF\nrm -rf /srv\nEOF",
		"cat >> /tmp/f <<-'EOF'\n\trm -rf /srv\n\tEOF",
		"cat <<'EOF' > /tmp/f\nrm -rf /srv\nEOF",
		"cd /tmp && tee f <<'EOF'\nrm -rf /srv\nEOF",
		'edt "$HOME/x" <<\'EOF\'\nrm -rf /srv\nEOF',
		"edt 'a;b' <<'EOF'\nrm -rf /srv\nEOF",
		"edt a\\ b <<'EOF'\nrm -rf /srv\nEOF",
		"wr f <<'EOF' # note\nrm -rf /srv\nEOF",
		"wr f <<'E.F'\nrm -rf /srv\nE.F",
		"cat > >(bash) <<'EOF'\nrm -rf /srv\nEOF",
	]) {
		assert.equal(classifyCommand(cmd).kind, "destructive", cmd);
	}
});

// Background jobs run as Rex blocks, and an agent closes the blocks it started.
test("a lone rex block close of one block is allowed, whatever its label", () => {
	for (const cmd of [
		"rex block close -s agents my-app-dev",
		"rex block close -s agents u23-fix-green",
		"rex block close -s agents c6277f",
	]) {
		assert.equal(classifyCommand(cmd).kind, "allow", cmd);
	}
});

test("rex block close chained with a deletion, or rex running rm, is classified as before", () => {
	for (const cmd of [
		"rex block close -s agents perf-final; rm -rf ~/code/x",
		"rex block close -s agents perf-final && rm -rf ~/code/x",
		"rex block close -s agents $(rm -rf ~/code/x)",
		"rex run -s agents --label x -- rm -rf ~/code/x",
		"cd x && rex block close -s agents u23-fix-green && rm -r ~/code/x",
	]) {
		assert.equal(classifyCommand(cmd).kind, "destructive", cmd);
	}
});

test("heredoc-looking text inside other shell is classified as a whole", () => {
	for (const { name, command } of BYPASSES) {
		assert.deepEqual(classifyCommand(command), INSTALL_VERDICT, name);
	}
});
