# Orchestrator mode

Orchestration runs the main session as a dispatcher: subagents gather information, implement work units and verify results, and the main session touches no files beyond a one-line edit that would cost more to dispatch.

## Core principle

Reading a large file, running `rg` across the repo, fetching web docs or editing anything during an orchestration session burns the context window that has to stay clean to hold a faithful overview of the whole task.

The main session's context holds the plan, the running status of each work unit, and the open risks.
File contents, diffs, search results and web pages stay in the subagents and come back as a summary.

## The loop

1. Break the task into work units, riskiest first.
   A unit is small enough that one subagent can carry it out and report back concisely: implement a change, run a search, rephrase a section, write a test, gather docs.
   Each implementing unit names at most three acceptance criteria, the exact command or read that proves them, and the files it likely touches.
   A unit whose title needs an "and", that needs more criteria or that spans two subsystems is two units.
2. Settle the plan.
   Run the doubt pass first when its triggers (below) hold.
   When any unit cannot be undone (a migration, a deletion, a deploy, a publish or send, a public API change) or the user asked to review the plan first, post it and stop until the user gives an explicit go; a hedged reply is not one, and a go covers the plan it answered, not units added later.
   Any other plan is posted in one message and executed.
3. Dispatch the next unit.
   Pick the agent (`worker` to implement, `scout` or `researcher` to gather, `reviewer` to check) and give it a contract: the goal, what is in and out of scope, the acceptance criteria with their command, what to report.
   Point at the plan, research notes and files by path instead of paraphrasing them, since a paraphrase drops the details the child needs.
   Judge by risk, as for review, whether a unit that adds or changes behaviour runs as two dispatches: a worker writes the first failing test (the reproduction or the most important behaviour) without being asked for the code and commits it on the branch, then a second worker makes it pass without changing that test and goes on one test at a time, verified by the full suite; the branch merges with `--squash`, so main never holds the red commit.
   Complex or critical code gets the split; a small fix stays one dispatch.
4. Collect a short status: what was done, what was not, risks and surprises.
   Keep the summary, never the raw output.
5. Verify with fresh eyes (`SKILL.md`, "Check with fresh eyes") every unit that changed files.
6. Accept the unit: commit only its paths and push.
   Check `git status` and note the starting `HEAD` before the first worker, so changes that were already there are never staged with the work and the task's whole diff is `<start>..HEAD`.
   Every two or three units, have the full test suite run, not only the unit's own command.
7. Loop or escalate.
   Blockers get an agent dispatched to fix them; a scope or product decision goes back to the user.
   Merging a unit that passed review, fixing its accepted findings and checking a technical unknown are the orchestrator's own steps, never a question to the user.
   Those decisions go to one board, a report page with question cards (`documents` skill), and the chat reply only names it.
   After each comment export the board is rewritten so what is new for the user stands at the top: the questions still open, what happens with each of their comments, and one status line per item; an answered card becomes a line under Decided.

Keep writes single-threaded: one writing agent at a time per worktree.
Parallel writers each get their own worktree (`SKILL.md`, "Starting a child"); reading, review and validation parallelize freely.

## Doubt pass

A plan or a decision that crosses a module or service boundary, asserts a property no test checks (idempotence, ordering, concurrency) or cannot be undone gets an adversarial review before it stands.
Dispatch the reviewer (as a pair when two model families are configured, `SKILL.md`, "Check with fresh eyes"), told to find what is wrong, and give it the plan verbatim or the artifact by path plus its contract, never the reasoning that produced it.
A plan has no code path yet, so the prompt replaces the review skill's reachability gate with the plan line and a concrete failure scenario.
Sort each finding: a misread of the contract (fix the contract, then rerun), actionable (fix it), an accepted trade-off (named in the final report), or noise (drop it).
Stop after three rounds, or after two rounds whose findings were all real yet none actionable, and take what is left to the user.

## Definition of done

The task is done when all of these hold, and the final report lists any that do not as open:

- every unit's acceptance criteria met, each with the command that proved it and its outcome
- the repo's checks green on the final tree, not only per unit
- the bar guard (`code/review/SKILL.md`) clean on `<start>..HEAD`
- the fresh-eyes review passed for every unit that changed files
- prose a person reads through the `writing` skill's fresh reviewer
- the docs the repo requires updated in the same commits (README inventory, `decision-log.md`)
- each unit committed and pushed, with nothing unrelated staged

## Rhythm

The loop is a conversation: dispatch a unit, end the turn, read the report when its message starts the next one, decide the next unit.
For independent read-only units, start several children in one turn; each report arrives as its own message.

A unit that is genuinely independent and long (a slow build, a broad research sweep, a batch nothing downstream needs yet) needs no waiting turn: dispatch it, then keep working or hand back to the user, and its report arrives when it ends.

## Model policy

Every subagent runs on its definition's default model.
Override with `--model` only for cause.
The standing cause is the review pair: with two model families configured, every fresh-eyes review and doubt pass runs on both in parallel, so each catches what the other is blind to (`SKILL.md`, "Check with fresh eyes").

## Compacting mid-flight

Compaction (`smart_compact` or pi's own) replaces the main session's context, while a child keeps working through the boundary in its own process, and its exit message reaches the session afterwards.
What the compacted context loses is which children are out and what each report is for.

Before compacting, wait for any child whose report the handoff or the next decision depends on; a worker that is nearly done is cheaper to wait for than to race.
For any other child, the handoff carries its name, its report path and the one-line check the continuation owes it; `agent ls` lists them again after the boundary.

## When the running state outgrows the context window

Persist it to `.agents/workflow/<slug>/state.md`: the starting `HEAD`, then one line per unit (status, commit, worker name, report and findings paths, next step), open risks and approvals still pending.
Update it whenever a unit's state changes, and refresh from a concise read of that file rather than holding everything at once.
A resumed session rereads the file and `git status` before the next dispatch, and takes no approval from the earlier conversation for granted.
