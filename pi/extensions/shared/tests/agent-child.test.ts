import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { isAgentChild } from "../agent-child.ts";

const saved = process.env.AGENT_PARENT;
beforeEach(() => {
	delete process.env.AGENT_PARENT;
});
afterEach(() => {
	if (saved === undefined) delete process.env.AGENT_PARENT;
	else process.env.AGENT_PARENT = saved;
});

test("a session is an agent CLI child exactly when AGENT_PARENT is set", () => {
	assert.equal(isAgentChild({ AGENT_PARENT: "01a2711c-eb04", AGENT_NAME: "scout-1" }), true);
	assert.equal(isAgentChild({ AGENT_NAME: "scout-1" }), false);
	assert.equal(isAgentChild({ AGENT_PARENT: "" }), false);
	assert.equal(isAgentChild({}), false);
});

test("isAgentChild reads process.env by default", () => {
	assert.equal(isAgentChild(), false);
	process.env.AGENT_PARENT = "01a2711c-eb04";
	assert.equal(isAgentChild(), true);
});
