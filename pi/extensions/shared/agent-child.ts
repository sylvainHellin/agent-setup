/**
 * Whether this pi runs as a subagent started by the `agent` CLI (`agent run`): its wrapper
 * (`session-channel/src/agent-cli.ts`, `cmdChild`) starts pi with `AGENT_PARENT` set to the lead
 * session's id and `AGENT_NAME` to the child's name. A main session never has `AGENT_PARENT`.
 */
export function isAgentChild(env: NodeJS.ProcessEnv = process.env): boolean {
	return Boolean(env.AGENT_PARENT);
}
