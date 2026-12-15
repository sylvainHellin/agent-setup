/**
 * Entry point of the `agent` command (wrapper script bin/agent): pi subagents in Rex tabs, alarms
 * and messages through the session-channel inboxes (src/agent-cli.ts). `agent --help` prints the usage.
 *
 *   node --no-warnings agent.ts <command> [args]
 *
 * Imports nothing from pi, so plain node runs it.
 */

import { fileURLToPath } from "node:url";
import { main } from "./src/agent-cli.ts";

const code = await main(process.argv.slice(2), {
	env: process.env,
	cwd: process.cwd(),
	script: fileURLToPath(import.meta.url),
	out: (s) => process.stdout.write(`${s}\n`),
	err: (s) => process.stderr.write(`${s}\n`),
});
process.exitCode = code;
