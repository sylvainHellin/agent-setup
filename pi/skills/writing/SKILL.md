---
name: writing
description: "Must load before drafting, editing or reviewing any text a person reads (chat replies, notes, emails, letters, posts, slides, reports, READMEs, abstracts, rebuttals), and for style or AI-tell checks."
---
# Writing guidelines

This skill teaches you how to write properly.

## Common AI tells to avoid

Each of these is mechanical and avoidable.

- Em-dash in a title. Wrong: `Journal Paper 2 — The Goal`. Right: `Goal of the 2nd journal paper`
- Two-beat tagline after a colon, in any title, subject line, heading or headline. Wrong: `Survey results: real numbers, finally in production`. Right: `Survey results: the numbers are in the dashboard`. The line states the content; the punchy second beat is the tell (German subtitles: `german-copy.md`). The comma version in a kicker or label is the same tell: `The morning, in German` -> drop the label or state it plainly.
- Meta-comment in a parenthetical. Wrong: `Paper boundary (headline)`. Right: `Paper boundary`. The bracket narrates the layout instead of being the content; delete it.
- Bold label glued to prose. Wrong: `**Summary:** we found three gaps.`. Right: `Three gaps were found` (use a real heading if a section marker is needed).
- Announcing a distinction instead of stating it. Wrong: `A and B answer two different questions. A returns addresses; B returns messages.` Right: `A returns addresses; B returns messages.` The first sentence tells the reader a difference is coming instead of being the difference; same tell as the meta-comment above, outside a parenthetical. A colon-fronted framing clause is the dressed-up version of it: `One point we could not ignore while reading: the papers were AI-generated` -> `The papers were AI-generated`. Length does not make it a different tell.
- Empty negated foil. Wrong: `separate tracks, so attribution is structural, not guessed`. Right: `separate tracks make attribution structural`. Delete a foil that only restates the positive as a negation. Keep one that names a concrete alternative the reader would otherwise assume: `the current state of the art, instead of listing the whole history of the topic` earns its place, because students really do write the history. Never contort a sentence into two to dodge this rule.
- Defining by negation. Wrong: `It is not an ontology for extraction`, or a list of what a paper does not claim. Right: state what the thing is and what it claims; limits go in the limitations section, not in the purpose or positioning.
- Personified artifact. Wrong: `The page says so.`, `the report argues`, `the email asks`. Right: name the person who wrote it, or state the fact with its source: `I marked the figure as unverified on the page`. A page, file or document does not say, argue or decide anything.
- Stacked nouns. Wrong: `title block field extraction error rate analysis`. Right: `how often the model misreads a title block field`. Three or more nouns in a row force the reader to rebuild the relations the prepositions would have given.
- Long subject-verb distance. Wrong: `The model, which was fine-tuned on 4,000 German drawings from ten projects with title blocks in three layouts, fails on scans.` Right: `The model fails on scans. It was fine-tuned on 4,000 German drawings from ten projects.` Keep the verb within a few words of its subject.
- Reduced object relatives. Wrong: `the schema the pipeline the team built expects`. Right: `the schema that the team's pipeline expects`. Keep the `that` or `which`, and never nest one relative inside another.
- Marketing staccato. Wrong: `Faster. Cleaner. Done.` or a closing punchline like `Nothing else.`. Right: plain sentences in the register of the artifact.
- Verbless fronted opening. Wrong: `Venue is the main auditorium. Planned are 25 minutes. Requested is an overview.` Right: `The event takes place in the main auditorium. The slot lasts 25 minutes.` The nominal lead drops the agent and turns prose telegraphic; two in a row already reads as machine.
- Fact packing. Wrong: one sentence carrying the venue, the slot length and the audience profile through a colon and an appositive tail. Right: one fact per sentence, and cut the facts the reader can infer.
- Over-explanation. Wrong: justifying a deadline (`so that I can publish the programme`), naming a constraint twice, profiling a reader who knows the context. Right: state the ask alone; a softener (`I only need the slides three days before`) beats a tightener (`at the latest`).
- Content the reader already has. Give the headline number and let the attachment, table or figure carry the breakdown. Cut your own tooling trail with it: the column you computed, the file you edited, the administrative step you take next. None of it changes the decision you are asking for.
- Uniform paragraph rhythm. Four paragraphs of two sentences at near-equal length is a machine signature. Vary the block length and let a short question stand on its own line.

## Closing reply in a chat session

The user often reads only the latest reply of a session, and judges the work by it.
So it stands alone, and it stays lean: they ask a follow-up when they want the detail.

Sections, in this order, only the ones that carry content: `## Answer`, `## Commits`, `## Implementation summary`, `## Notes`, `## Questions`.
Tests run, files deleted and paths touched belong inside the implementation summary, not in sections of their own.
More than two questions, a figure, a table or a concept to explain go into an HTML report page instead (`documents` skill: `tidemark new`, question cards), and the reply gives its link.
Questions asked in such a page live only there as question cards; the chat reply says how many wait in the page instead of repeating them.
A time or cost estimate in a recommendation counts what the agent can do and states only the share the user still has to do themselves.
Before the reply leaves a check, a fix or a merge open, or asks "Should I ...?", do it when it is reversible; only the user's judgement, their credentials or an irreversible step stays open for them.
State the conclusion and the path; drop the reasoning, the verification narrative, and anything the commit message already carries.
Text the user will copy out (a message, an email body, a form answer, a snippet) goes in a plain fenced code block, never in `> ` blockquotes, which do not copy cleanly from a terminal; this holds in a chat reply and in a `.md` file alike.

Wrong:

> Done. The repo is clean apart from `settings.json`, which is permanently "modified" because the clean filter strips its machine-local keys; nothing to commit there, ever.

Right:

> Done: the repo is clean.
> Reminder: `settings.json` is always "modified" because we strip the machine-local keys before committing.

The wrong version fails twice: one convoluted sentence carrying three facts at once, and a closing flourish (`nothing to commit there, ever`) that carries none.
Same tell, other form: narrating your own diligence (`I verified why rather than assuming`).
Delete the narration and keep the finding, and keep the finding only when the user needs it.

## Reviewing a draft the user wrote

Judge it against the purpose the user states for it, not against the framework or note it was built from.

## Review with fresh eyes after editing

After a draft exists, do not self-review it in the same context that wrote it; dispatch a fresh reviewer agent and name this skill in the dispatch so it loads the checklist below.
Point the reviewer at the artifact file(s).
It reports, per violation: `file:line`, the exact offending text, the rule, and a severity.

### Checklist for the review

#### Mechanical checks

Using `rg`:

| Rule | Command (`rg -n ... <file>`) |
|---|---|
| No em/en dash | `rg -n '[—–]' <file>` |
| No `--` as a dash | `rg -n ' -- ' <file>` |
| No `**Label:**` in prose | `rg -n '\*\*[^*]+:\*\*' <file>` |
| No emoji | `rg -n '[\x{1F000}-\x{1FAFF}\x{2600}-\x{27BF}\x{2190}-\x{21FF}\x{2B00}-\x{2BFF}]' <file>` |
| Meta-comment parenthetical | `rg -n '\((headline|title|subtitle|caption|placeholder|draft|note|TODO)\)' <file>` |
| Contrast-scaffold aid (read the hit; many `, not ` and `, never ` are legitimate) | `rg -n ', (not\|never) ' <file>` |
| Slop vocabulary (read the hit; some fit in context) | `rg -ni '\b(delve\|leverage\|utilize\|showcase\|underscore\|pivotal\|testament\|garner\|foster(ing)?\|intricate\|robust\|boasts\|serves as\|stands as)\b' <file>` |
| Decision number cited inline (read the hit: state the decision in words or drop the number) | `rg -n '\bD[0-9]{1,3}\b' <file>` |
| Ticket ID cited inline (read the hit: say what the ticket is about beside the ID, since a reader rarely knows tickets by number) | `rg -n '\b[A-Z]{2,6}-[0-9]+\b' <file>` |

#### Judgment checks

Read the text and use your own judgment.

- Register matches the artifact: formal academic for co-author-facing prose, plain third person for notes and reports. German reader-facing text stays impersonal (no "Du"), with no Denglisch or calques (`german-copy.md`).
- Not first person as the user unless they commissioned a draft in their name (an email or letter they send); notes, reports, and summaries stay neutral third person.
  READMEs and repo docs take the same neutral voice, with no "I", "my", "you" or "your": `Built by me` -> `Own tools`, `Link the parts you want` -> `The parts to use are linked`.
- Purpose before mechanics: state what a thing is for before how to use it.
- An asset carries only what must persist; anything the presenter says out loud is not on the slide or board.
- Reader-facing elements (titles, subtitles, captions, headers) carry no presenter-thinking or direct audience address; that voice belongs in the speaker notes. Wrong as a subtitle: `Where your steer would help most`. Right: drop it or state the topic (`Open decisions`); the addressed-to-you version goes to the speaker notes.
- Semantic line breaks: one sentence per line, never column-wrapped or split mid-sentence, in `.md` prose, chat replies and email bodies alike.
  A line running well past a full sentence without a break is a smell to inspect.
- Ends on the last substantive item. A closing offer the reader could make themselves (`Happy to go through this in the next meeting.`) is a flourish; delete it. Holds for emails and notes, not only for chat replies.
- Claims carry sources.
- Cut filler and hedging, prefer active voice: `in order to` -> `to`, `due to the fact that` -> `because`, delete `it is important to note that`; name the actor instead of the passive; drop an adverb propping up a weak verb or replace it with the number.
- Prefer the concrete word over an abstract metaphor noun (`substrate` -> base, `surface` -> the API, `wedge in` -> add), and name the mechanism or a number rather than a feeling: say what a thing does, not how it reads.
- No aphorism, slogan or dramatic tag that sums up instead of informing (`The plan is an artifact a human checks.`, `and the difference matters`): state the fact or delete the sentence.
- No sentence announcing what follows (`Three details make this exact rather than approximate.`): start with the first detail.
- Every reported number names its metric and its unit, and every percentage says what it is a percentage of; figures and their axis labels need this most.
- A ticket ID in a chat reply or briefing comes with what the ticket is about: wrong `PROJ-68 has a comment that corrects the earlier one.`, right `The membership ticket (PROJ-68) has a comment that corrects the earlier one.`
- Cold read: reread every edit as a stranger with no memory of the prior version; delete any sentence that only reacts to how it was previously worded.
- A design page states the design as it stands and its open issues in sentences a reader without the decision log follows: no decision numbers, no account of what replaced what.
  Wrong: `Every value space a jurisdiction or a company may partition differently is a module beneath a core root, so a deployment that cuts an axis differently loads another module instead of editing the core (D60).`
  Right: `A value space that companies or jurisdictions model differently, such as the phases, is a module beneath a core root. The core class keeps instances interoperable, and a company can still adapt the module to its work.`
- No wide tables in a Markdown document meant for review in a terminal editor: use per-item headings or bullet lists instead.
