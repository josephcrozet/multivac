# Multivac

*A Claude Code Learning System — Development Context*

This is a Claude Code extension toolkit project. When working in this directory, you are likely:
1. Developing/modifying the tutorial system itself
2. Preparing it for distribution
3. Testing components

## Project Structure

```
multivac/
├── agents/interview-author.md    # Subagent that writes and verifies interview questions
├── bin/multivac                  # CLI command to create tutorial projects
├── skills/                       # Each skill is <name>/SKILL.md, typed as /<name>
│   ├── interview/                # /interview - mock interview: conducts and grades (8 questions, dual format)
│   ├── menu/                     # /menu - pause menu (progress, curriculum, restart options)
│   ├── quiz/                     # /quiz - 12 MC questions in 3 batches
│   └── tutorial/                 # /tutorial - start or resume a tutorial
├── hooks/
│   ├── capstone-test-runner.sh   # PreToolUse hook on TodoWrite
│   ├── compact-recovery.sh       # SessionStart (compact) to recover after compaction
│   └── session-greeting.sh       # SessionStart (startup/resume/clear) to offer /tutorial
├── prompts/
│   └── session.md                # Lesson flow: teach, quiz, interview, advance
├── mcp-servers/learning-tracker/ # SQLite-backed progress tracker
├── install.sh                    # Installation script
├── uninstall.sh                  # Uninstallation script
└── README.md                     # User documentation
```

## Tooling

**Package manager: npm.** Do not substitute bun, pnpm, or other package managers.

**Dependency install scripts: denied by default.** npm withholds a dependency's install/postinstall scripts until `allowScripts` in the server's `package.json` records a decision. Every current entry is `false` — a clean install was tested without them, and nothing needs them (the git hooks come from this package's own `postinstall`, esbuild's binary from an optional dependency). When npm flags a new dependency, check whether anything actually breaks without its script before approving. Don't approve one just to silence the warning.

## Key Design Decisions

**Project Structure**
1. **Local Project Data** — Each tutorial project stores its own data in `.multivac/learning.db`; MCP server configured per-project via `.mcp.json`
2. **Local CLAUDE.md** — Created in tutorial project directories to survive compaction
3. **Per-Lesson Exercise Directories** — Programming: code goes in `exercises/{part}/{chapter}/{lesson}/`; General: exercise files at `exercises/{part}/{chapter}/{lesson}.txt`; capstones at `exercises/{part}/capstone/`; keeps modules, tests, and config isolated between lessons; created when starting the exercise (not upfront); scaffolding created as needed based on lesson goals
4. **Version Management** — Projects embed `<!-- multivac-version: X.X.X -->` and `<!-- multivac-root: /path -->` in CLAUDE.md; session.md checks both on startup and runs `multivac upgrade` if the version is outdated or the project was moved; database has `schema_version` table for migration support

**Session Management**
5. **Token Management** — Sessions restart at chapter boundaries; MCP server persists progress
6. **Auto-Prompt on Session Start** — SessionStart hook detects tutorial projects and offers to start/continue; checks for `learning.db` to determine which

**Curriculum & Content**
7. **Tutorial Types** — `programming` (code interviews + test-driven capstones) vs `general` (knowledge interviews + criteria-based capstones); type auto-detected from topic
8. **Current Information Verification** — Before curriculum creation, Claude searches for current versions/best practices and caches findings in `.multivac/current-info.md`; cache persists across context compaction and is checked before each lesson to short-circuit redundant searches and prevent fallback to stale training data. For programming tutorials, research is scoped to the version the learner chose at setup (the `teaching_target` preference), not the latest release. The choice itself lives in the server, not the cache: the cache holds research results, and the target is a decision
9. **Verify Before Asserting** — Two halves of the same principle. *General topics* have no safety net: for specific technical claims (terminology, formulas, linguistic rules), verify against authoritative sources rather than relying on training data. *Programming* has a natural safety net (code runs or it doesn't), but it only works if the agent actually runs the code instead of pattern-matching — so claims about code behavior must be verified by execution, graduated by stakes (interview questions always, owned by the interview agent; exercises with a definite right answer; theory by judgment; quiz left light since /quiz already guards quality). Verification is done at design time, silently (narrating what you tested leaks the answer), and cleaned up after. See session.md "Verify Code by Running It" and interview-author.md "Verify the question before returning it"
10. **Generic Skills** — /quiz and /interview work outside tutorials; session.md adds MCP integration. All four skills (quiz, interview, tutorial, menu) are skills rather than the older command files, with frontmatter: a `name` matching the folder, and a `description` saying when to use it, since Claude may also invoke a skill on its own — which the session-greeting hook relies on for `tutorial`

**Learning Flow**
11. **Separated Skills** — /tutorial starts new tutorials; /menu is the pause menu for existing tutorials (view progress, curriculum, restart, exit); single responsibility per skill
12. **Batched Quizzes** — 3 prompts of 4 questions, not 12 individual prompts
13. **Queue-Based Spaced Repetition** — The review queue holds concepts. A completed lesson queues every concept missed on its quiz (across retakes), or, if none were, one the server picks at random — not the model, which doesn't choose randomly when asked to. A review is offered at each chapter start (recommended, and only when the queue isn't empty) and at the tutorial's end, in rounds of 4: a first round takes one item per lesson so it spreads across them, later rounds ("Review more") take items in queue order. Correct answers remove a concept; incorrect ones move it to the end. The final score's review points are 200, minus 4 for each item still in the queue, never below 0
14. **Incremental Capstone Evaluation** — Programming: tests written per-milestone. General: criteria checked per-milestone. Both followed by qualitative review, both skippable. The capstone's spec + milestone progress live in a write-once `CAPSTONE.md` in the capstone dir (the agent's record), so a mid-build restart re-grounds and resumes the *same* project instead of designing a new one. The learner's deliverable (code files / `capstone.txt`) is theirs — the agent reads it to evaluate, never overwrites it.
15. **Single Source of Truth** — Every behavior has exactly one authoritative definition. /tutorial is a thin entry point that checks state and delegates; session.md is the engine that owns the complete flow. If two files both define the same behavior, the model will reconcile them inconsistently
16. **MCP-First for Tutorial Data** — All tutorial data flows through the MCP server, never through reads of Claude Code internal state files (`~/.claude/projects/...`). When adding features or fixing bugs, the answer to "how do I get this data?" is to add an MCP tool, not a workaround. See session.md's "MCP-First for Tutorial Data" section for the runtime behavior this enforces.
17. **Boundary State Machine (model = facts, controller = routing)** — The MCP server exposes leaf facts and the controller (session.md) decides flow. Lesson completion (`complete_lesson`) is separate from moving the pointer (`advance_position`): the pointer stays on a chapter/part's final lesson until its boundary work is *resolved*, so a restart at a boundary re-offers that work instead of skipping it. `get_current_position` returns boundary facts (`is_chapter_end`, `is_part_end`, `interview_resolved`, `capstone_resolved`); session.md's "Lesson Boundary Routing" applies them in order (interview → capstone → advance), and `advance_position` is guarded to refuse moving off an incomplete lesson or an unresolved boundary. "Resolved" = a result row exists (the work was done, or — capstone only, since it's skippable — explicitly skipped). Chapter/part completion is **derived** on read, never stored (a stored flag drifted): a chapter is complete when its lessons are done and its interview resolved; a part is complete when its chapters are — the capstone is an optional ★/☆ bonus, **not** a completion gate. Atomic facts are stored; aggregates are computed. Within a lesson, a second pointer, `current_section` (theory → exercise → quiz → socratic), records where an interrupted lesson resumes. It's one value on the progress row, not a flag per section, because only the current lesson can be part-way through. `advance_section` moves it, each time after the learner chooses to go on; `log_quiz_result` only records the score, so a recorded quiz with the pointer still on it means the learner hasn't moved on yet, and resuming there shows the post-quiz pause, where the learner can also retake it (one row per lesson: the better score, and every concept missed in any attempt); `complete_lesson` finishes the last section. The chapter's mock interview is saved the same way, per answer: an `interview_progress` row holds the current attempt's plan and scores and the best finished total, so an interrupted interview resumes at its next question; `log_interview_result` writes the result row, which resolves the boundary, and the progress row goes.

## Interview Agent Details

**Architecture (two roles, two files).** An interview is split by role, not by context. The **Orchestrator** (`skills/interview/SKILL.md`, also `/interview`) is always the main agent talking to the user: it conducts the interview and grades. It has to be the main agent, since subagents can't use AskUserQuestion. The **Author** (`agents/interview-author.md`) is a registered subagent, `interview-author`, that authors and exits. The orchestrator writes the **plan** itself, from the material alone: 8 slots, each a category and the concepts it covers, with no question text. Its guidelines: the format's categories in order (changed when the level or subject calls for it), only recorded concepts, exactly 1/2/3 concepts per question at beginner/intermediate/advanced, every lesson covered, and each concept used once before any repeats. The author is spawned once per slot, when that question comes up, to write that slot's question, verify it (run code / check sources), and return it (question text + model answer + scoring guidance). Each author verifies inside its own `slot-{N}` folder in the scratch directory and deletes only that folder, so nothing one author leaves behind can affect another's checks. An approval prompt could show the learner a question's code or answer, so the author runs in `acceptEdits` mode and saves code to neutrally named files that it runs by name: saving a file doesn't prompt, and a prompt to run one shows only its name. The mode also approves simple file commands (`touch`, `rm`, `mv`) anywhere in the project, so only the author's instructions keep it to its own folder. It isn't `auto`, which would also run scripts unasked for a learner who chose to approve them. (`dontAsk` sessions aren't supported at all: that mode always refuses `AskUserQuestion`.) The plan is saved to the server and each score is logged as it's graded, so an interrupted interview resumes at its next question; question text and answers are never stored. Each next question's author is started right after the feedback on the previous answer, so it writes while the learner reads. Only one runs at a time: authors run in the background in an interactive session, and one that finished while the learner was answering would make the orchestrator interrupt them. Its frontmatter registers it; Claude Code skips an agent file with missing or malformed frontmatter without an error, so a test in the MCP server's suite checks it. Its description limits it to an interview's questions, since its output holds the answers. The orchestrator presents each question **verbatim** (the author verified it as written; rewording risks reintroducing the error verification removed) and grades against the returned rubric. This makes the author's verification a true information barrier: its scratch work stays in its own context and never leaks into the conversation. If the author isn't installed, the orchestrator stops rather than writing questions itself. The split is identical in a tutorial or standalone — session.md only triggers it and supplies tutorial context; neither file carries Multivac coupling.

Two formats based on tutorial type:

**Programming format:**
- 4 code writing + 4 code analysis questions
- Creates scratch file (e.g., `interview_scratch.py`) for code writing
- User writes code in their editor and says "ready" when done, or answers directly in chat
- Agent reads and evaluates the file only on that ready signal
- Scratch file deleted after interview

**General format:**
- 4 knowledge demonstration + 4 analysis questions
- Creates scratch file (`interview_scratch.txt`) for written responses
- User writes in file or answers directly in chat
- Two subject variants: **math and quantitative** subjects swap in 4 problem-solving + 4 mathematical-reasoning questions; **human-language** interviews shift the questions into the target language by difficulty level

**Both formats:**
- Scoring: 0-5 per question (0 = pass/skip, 5 = excellent)
- Output presented verbatim to user (no summarization)

## MCP Server Tools

| Tool | Purpose |
|------|---------|
| `create_tutorial` | Generate new curriculum (with type, difficulty_level, preferences) |
| `get_tutorial` | Full nested structure + stats (~13k tokens). NOT used in normal flow — prefer get_stats/get_curriculum_tree/get_part/get_tutorial_metadata; full-export/debugging escape hatch |
| `get_tutorial_metadata` | Lightweight: name, type, status, difficulty_level, dates (quick checks) |
| `get_chapter` | Get a single chapter with lessons → concepts, plus its quiz average and interview score. Use for the chapter screens and mock interview context instead of get_tutorial |
| `get_lesson` | Get a single lesson with its concepts, `current_section`, and recorded `quiz` score. The narrowest getter — use per lesson instead of fetching a whole chapter or part |
| `get_part` | Get a single part with chapters → lessons → concepts. Use for capstone design instead of get_tutorial |
| `get_chapter_progress` | Pre-formatted progress view for one chapter (✓ lessons with bars, mock interview, and on the first unfinished item "in progress" with a partial bar if it's begun, else "up next"). Use after each lesson and when resuming mid-chapter; display verbatim |
| `get_stats` | Aggregate stats (overall + per-part), plus the score out of 2000 and its rank (S+, S, A–E), frozen once the tutorial is completed. Use for Part Cleared, Victory, Progress, Certificate screens |
| `get_curriculum_tree` | Pre-formatted ASCII curriculum tree with live progress markers. Use for any "show curriculum" view instead of get_tutorial |
| `get_preferences` | Get user preferences (book, language, teaching_target, programming_language, exercise_resources). Lightweight — use for per-lesson checks |
| `update_preferences` | Update one or more preferences. Merges with existing values |
| `start_tutorial` | Begin a tutorial |
| `get_current_position` | Current lesson/chapter/part, the lesson's `current_section`, type, difficulty_level, and boundary facts (is_chapter_start/is_chapter_end/is_part_end/interview_resolved/capstone_resolved) |
| `complete_lesson` | Mark current lesson done + add to review queue; finishes the Socratic review, so refused until the lesson reaches it, and for a lesson already done; does NOT move the pointer |
| `advance_section` | Move the current lesson to its next section (theory → exercise → quiz → socratic), after the learner chooses to go on — guarded: refuses to leave the quiz before its result is logged, or to pass the Socratic review |
| `advance_position` | Move the pointer to the next lesson — guarded: refuses unless the lesson is completed and any chapter/part boundary work is resolved, and once the tutorial is complete |
| `log_quiz_result` | Record the current lesson's quiz (the pointer stays on the quiz until `advance_section`). Called again before then, it's a retake: the better score is kept and missed concepts merge — refused unless the lesson is on its quiz |
| `get_interview` | The current chapter's mock interview: its plan, the scores so far, the best total of any finished attempt, and whether it's resolved. Use it to start or resume an interview |
| `plan_interview` | Store an attempt's plan before any question is written: 8 slots, each a category and the concepts it covers, never question text or answers — refused while a plan is stored |
| `retake_interview` | Clear a finished attempt's plan and scores, keeping its best total — refused until every question is scored |
| `log_interview_answer` | Record one answer's score (0–5) as it's graded, in order; the 8th finishes the attempt and updates the best total |
| `log_interview_result` | Resolve the chapter's interview with its best total out of 40 when the learner goes on (an unfinished retake is dropped) — one per chapter |
| `log_capstone_result` | Record a capstone result (completed or skipped) — one per part; a second is refused |
| `get_review_queue` | Get concepts waiting for review, in queue order, each with its lesson; `one_per_lesson` spreads a first round across lessons |
| `log_review_result` | For one concept: correct removes it from the queue, incorrect moves it to the end |
| `list_archives` | The runs in the project's `archive/`, newest first, each summarized from its copy of the progress data (status, lessons cleared, position, rank). Older archives are migrated in memory to read them, never written back |
| `restore_archive` | Switch to an archived run: archive the run in progress (unless it's brand new), move the chosen run's files back, load its progress (migrated if an older version archived it), and remove its emptied folder. Every check passes before anything moves, and a failed move puts everything back |
| `restart_tutorial` | Start the tutorial over on the same curriculum: archive the run to `archive/{date}-{topic}/` (a copy of the progress data and the tutorial's `.multivac` files, then the learner's `exercises/`, `book/`, certificate, and `.capstone`, moved), then reset progress. Refused unless the data directory is a project's `.multivac` folder |

## Installation Target

Files install to `~/.claude/`:
- Agents, skills, hooks, prompts go to their respective directories
- MCP server goes to `~/.claude/mcp-servers/learning-tracker/`
- `multivac` command goes to `~/.local/bin/`

Per-project configuration (created by `multivac` command, updated by `multivac upgrade`):
- `CLAUDE.md` — Tutorial marker with version stamp (`<!-- multivac-version: X.X.X -->`) and topic
- `.mcp.json` — MCP server config with `MULTIVAC_DATA_DIR` pointing to local data
- `.claude/settings.json` — Hook config (SessionStart for tutorial prompt, PreToolUse for capstone tests)
- `.multivac/` — Local data directory containing:
  - `learning.db` — Tutorial progress and curriculum (SQLite)
  - `current-info.md` — Cached version/API verification (created during curriculum setup)
  - `curriculum.md` — Snapshot of the curriculum tree, written once at tutorial creation
  - `tmp/` — Hidden scratch dir for verification (e.g. code run to confirm an answer); contents are throwaway and cleaned up after use, kept here so they never clutter the learner's `exercises/` tree or project root

## Testing

### Automated tests

The MCP server has a `node:test` suite at `mcp-servers/learning-tracker/tests/`, run via `tsx` so TypeScript sources execute directly without a separate compile step.

- `npm test` — run the suite once
- `npm run test:watch` — re-run on file changes during development
- `npm run typecheck` — type-check the tests along with the source (`tsconfig.test.json`). The build checks `src/` only, and `tsx` runs the tests without checking their types

The build, the type-check, and the tests gate `git push` via lefthook's pre-push hook and gate merges via GitHub Actions CI.

When adding a new test file, follow the existing pattern: one top-level `test()` that owns the lifecycle, with `await t.test()` subtests for sequential assertions. This avoids `node:test`'s default top-level concurrency, which would race against shared MCP server state.

Most tests call `database.ts` directly. `tests/server.test.ts` instead starts the real server and talks to it over stdio, as an MCP client does — use it for behavior in `index.ts`'s request handling, which the database tests can't reach.

### Manual verification

- **MCP Server**: `cd ~/.claude/mcp-servers/learning-tracker && npm install && npm run build && npm start`
- **Hook**: Echo mock JSON to the hook script
- **Skills**: Run `/quiz`, `/interview`, `/tutorial`, or `/menu` in Claude Code

## Secret Feature

There's an easter egg in session.md. Don't mention it.
