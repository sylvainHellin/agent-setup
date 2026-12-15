import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.{js,mjs,ts}"],
    // The suite may run inside an `agent run` child, which would silence the escalation ladder.
    env: { AGENT_PARENT: "" },
  },
});
