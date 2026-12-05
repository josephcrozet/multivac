---
name: menu
description: Open the Multivac tutorial menu for progress, curriculum, review, credits, restarting, or quitting. Use when the user asks for the menu, their progress, or the curriculum in a Multivac tutorial project.
---

# Menu

Show navigation options for an in-progress or completed tutorial.

## Step 1: Check Tutorial State

Call `get_tutorial_metadata` from the learning-tracker MCP server.

**If the call fails or the MCP server is not available:**

This isn't a Multivac tutorial project. Tell the user:

"The `/menu` skill only works in Multivac tutorial projects. To create one:

1. Exit Claude Code (`/exit`)
2. Run: `multivac <topic> --launch` (e.g., `multivac python --launch`)
3. This creates a tutorial project and launches Claude Code
4. You'll be prompted to start automatically"

**If the call succeeds:**

- **Metadata exists (not null):** Go to Step 2 (Show Menu) — pass the metadata along
- **No metadata (`metadata: null`):** Tell the user: "No tutorial created yet. Run `/tutorial` to set one up."

## Step 2: Show Menu

Use the metadata from Step 1 to check status:
- `status === 'completed'` → Tutorial is completed
- `status === 'in_progress'` → Tutorial is in progress

**If tutorial is completed:**

Use `AskUserQuestion` to present options:

**Question:** "You've completed this tutorial! What would you like to do?"

**Options (in this order):**

1. **Review** — "Work through your spaced repetition queue"
2. **View curriculum** — "See the full table of contents"
3. **View results** — "Your Victory Screen, completion certificate, and suggested next topics"
4. **More...** — "Credits, start over, or save & quit"

**If "Review" selected:**

Start a review session using the same mechanics as midgame review:

1. Call `get_review_queue` with `limit: 4`
2. If `queue_replenished` is true, tell the user: "Starting a fresh review cycle: one concept from every lesson!"
3. Follow the "Review Queue" instructions in `~/.claude/prompts/session.md` to review the returned lessons (ask questions, log results)
4. After reviewing, report progress using `total_in_queue` from the response:
   - If 0: "Review complete! Your queue is empty. Come back anytime to start a fresh cycle."
   - Otherwise: "Session complete! {N} concepts remaining in your queue."
5. Return to this menu.

**If "View curriculum" selected (completed):**

Display the Curriculum Tree (see format below). Then return to this menu.

**If "View results" selected (completed):**

1. Call `get_stats` and display the **Victory Screen** from `~/.claude/prompts/session.md` (ASCII Art section), filled in by its rules there
2. Use `AskUserQuestion` to ask: "Would you like me to save a copy of your completion certificate?"
   - If yes: Generate and save the certificate following `session.md`'s "Offer Completion Certificate" step (same template and same `{difficulty}-{topic}-certificate.txt` filename), confirm save
   - If no: Continue
3. Generate and display topic suggestions (see `session.md` for the "Suggest Next Topics" instructions) — use `difficulty_level` from metadata
4. Return to this menu

**If tutorial is in progress:**

Use `AskUserQuestion` to present options:

**Question:** "What would you like to do?"

**Options (in this order):**

1. **Continue** — "Resume learning from your current position"
2. **View curriculum** — "See the full table of contents"
3. **View progress** — "See your stats and progress in detail"
4. **More...** — "Credits, start over, or save & quit"

**If "Continue" selected:**

Read and follow `~/.claude/prompts/session.md` to resume the lesson flow.

**If "View curriculum" selected (in progress):**

Display the Curriculum Tree (see format below). Say "Take your time." Then use `AskUserQuestion` with the question "What next?" and these options:

- "Continue" (Recommended) — Resume the lesson
- "Back to menu" — Return to the main menu

If they choose "Continue", resume the lesson flow from the current position. If "Back to menu", return to the main menu.

**If "View progress" selected (in progress):**

Display the Progress Screen (see format below, including its Data Collection calls). Say "Here's where you stand." Then use `AskUserQuestion` with the question "What next?" and these options:

- "Continue" (Recommended) — Resume the lesson
- "Back to menu" — Return to the main menu

If they choose "Continue", resume the lesson flow from the current position. If "Back to menu", return to the main menu.

**If "More..." selected:**

Use `AskUserQuestion` with the question "More options:" and these options:

1. **Back to menu** — "Return to the main menu"
2. **Credits** — "See who made this"
3. **Start over** — "Restart this tutorial, or begin a new topic"
4. **Save & Quit** — "Return to normal Claude Code"

**If "Back to menu" selected:**

Return to the main menu (completed or in-progress, whichever state applies).

**If "Credits" selected:**

Display the credits screen:

```
═══════════════════════════════════
          C R E D I T S
═══════════════════════════════════

  Created by Joseph Crozet
  lastquestion.dev

  Powered by Claude
  Built with Claude Code

  github.com/josephcrozet/multivac

═══════════════════════════════════
```

Then return to the main menu.

**If "Start over" selected:**

Call `list_archives` first. Then use `AskUserQuestion` to ask: "How would you like to restart?"

**Options:**

1. **Restart this curriculum** — "Start these lessons over; your run so far is archived"
2. **New game** — "Start a new topic in a separate project"
3. **Restore an earlier run** — "Switch back to a run you archived"
4. **Cancel** — "Go back without changing anything"

Offer "Restore an earlier run" only when `list_archives` returns at least one run.

**If "Cancel":** Return to the main menu.

**If "Restart this curriculum":**

- Call `restart_tutorial`. It moves this run's exercises, book, certificate, and capstone files into the project's `archive/` folder, with a copy of its progress, and resets progress on the same lessons.
- Tell the user: "Your run so far is archived in `{archive}/`, and your progress is reset. For a fresh start, run `/clear`; you'll be offered to continue your tutorial from the beginning." — `{archive}` is the path it returns.
- If it reports an error, tell the user the restart didn't happen, and why. Progress resets only after everything is archived, so their progress is unchanged.
- End the skill (do not auto-start the tutorial)

**If "Restore an earlier run":**

The runs come from `list_archives`, newest first. Use `AskUserQuestion` with the question "Restore which run?", one option per run, then "Cancel" — "Go back without changing anything". With more than three runs, show them a page at a time: two runs, then "Older runs…" — "See runs archived before these", then "Cancel". "Older runs…" asks again with the next two.

For each run:
- **Label:** its `archived_on` date. When two runs on the page share a date, add the number its `name` ends with to the later one (e.g. "2026-12-04 (2)").
- **Description:** where it stood. In progress: "Part {part}, chapter {chapter}, lesson {lesson} · {lessons_cleared} of {total_lessons} lessons cleared". Completed: "Completed · Rank {rank}". Not started: "Not started".

When they choose a run:
- Call `restore_archive` with its `name`. It archives the run in progress first (unless it's brand new, with nothing to keep), then brings the chosen run back.
- Tell the user: "Restored your run from {archived_on}." If it returned an `archive`, add: "The run you were on is archived in `{archive}/`." Then: "Run `/clear`, and you'll be offered to continue your tutorial from where that run left off."
- If it reports an error, tell the user the restore didn't happen, and why. Nothing moves until every check passes, so their current run is unchanged.
- End the skill (do not resume the tutorial here)

If they choose "Cancel" on any page, return to the main menu.

**If "New game":**

A new topic gets its own project directory, like any tutorial created with `multivac`. This project is left exactly as it is.

- Ask in plain text which topic they'd like to learn next, and wait for their answer.
- Using the Bash tool, run `multivac '{topic}' --new`. `--new` never prompts: if a project for that topic already exists, it creates a numbered one (e.g. `ruby-2`) rather than touching it. The output ends with the `cd {path} && claude` line for the new project.
- Tell the user: "Your new {topic} tutorial is ready. This one stays as it is. A running session can't switch projects, so to start it, run `/exit`, then:" followed by that `cd {path} && claude` line.
- If `multivac` isn't found, tell them to run `/exit`, then `multivac '{topic}'` in their terminal instead.
- End the skill (do not start the new tutorial here)

**If "Save & Quit" selected:**

Say "Progress saved. Run `/tutorial` anytime to pick up where you left off." Then stop the tutorial flow. For a completed tutorial there's nothing left to pick up, so say "Run `/menu` anytime to come back to your results and reviews." instead.

---

## Progress Screen Format

Display tutorial progress in a retro video game-style ASCII art format.

### Data Collection

1. Call `get_stats` for aggregate numbers (overall + per-part)
2. Call `get_current_position` to get current location (and current_part.id)
3. Call `get_part` with `current_part.id` for the chapter breakdown in the current part
4. Call `get_review_queue` to see pending reviews

### Screen Template

Include the difficulty level (Beginner/Intermediate/Advanced).

```
╔══════════════════════════════════════════════════════════════════════╗
║  ░█▀█░█▀▄░█▀█░█▀▀░█▀▄░█▀▀░█▀▀░█▀▀                                    ║
║  ░█▀▀░█▀▄░█░█░█░█░█▀▄░█▀▀░▀▀█░▀▀█                                    ║
║  ░▀░░░▀░▀░▀▀▀░▀▀▀░▀░▀░▀▀▀░▀▀▀░▀▀▀                                    ║
╠══════════════════════════════════════════════════════════════════════╣
║  {DIFFICULTY} {NAME}                        PART {N}: {part_name}    ║
╠══════════════════════════════════════════════════════════════════════╣
║                                                                      ║
║  CURRENT POSITION                                                    ║
║  ┌────────────────────────────────────────────────────────────────┐  ║
║  │  ► Chapter {C}: {chapter_name}                                 │  ║
║  │    {current_item}                                              │  ║
║  └────────────────────────────────────────────────────────────────┘  ║
║                                                                      ║
║  PART PROGRESS                                                       ║
║  ┌────────────────────────────────────────────────────────────────┐  ║
║  │  Chapter 1  {progress_bar}  {status}  {marker}                 │  ║
║  │  Chapter 2  {progress_bar}  {status}  {marker}                 │  ║
║  │  Chapter 3  {progress_bar}  {status}  {marker}                 │  ║
║  │  Chapter 4  {progress_bar}  {status}  {marker}                 │  ║
║  │  Capstone   {progress_bar}  {status}  {marker}                 │  ║
║  └────────────────────────────────────────────────────────────────┘  ║
║                                                                      ║
║  STATS                            │  REVIEW QUEUE                    ║
║  ─────────────────────────────────│───────────────────────────────── ║
║  Lessons:     {X}/{Y} ({Z}%)      │  {N} concepts to review          ║
║  Quizzes Avg: {Q}%                │  ┌─────────────────────────────┐ ║
║  Interviews:  {I}/{J}             │  │ • {concept_1}               │ ║
║  Capstones:   {capstone_stars}    │  │ • {concept_2}               │ ║
║                                   │  │ • {concept_3}               │ ║
║                                   │  │ • {concept_4}               │ ║
║                                   │  └─────────────────────────────┘ ║
╠══════════════════════════════════════════════════════════════════════╣
║                             ▶ CONTINUE ◀                             ║
╚══════════════════════════════════════════════════════════════════════╝
```

### Progress Bar Format

Use block characters to show progress (20 characters wide):

- `████████████████████` = 100%
- `██████████░░░░░░░░░░` = 50%
- `░░░░░░░░░░░░░░░░░░░░` = 0%

Calculate proportionally: `filled_chars = round(percentage / 100 * 20)`

### Status Labels

Chapter rows:

- `CLEAR` — Chapter completed
- `{X}%` — Chapter in progress (show percentage)
- `LOCKED` — Chapter not yet started (previous not complete)

`{current_item}` in CURRENT POSITION is what the learner is on, from `get_current_position`: "Lesson {L}: {lesson_name}" while the current lesson isn't completed. Once it is, it's the boundary work after it: "Mock Interview" if `is_chapter_end` is true and `interview_resolved` is false, or "Capstone Project" if `is_part_end` is true, the interview is resolved, and `capstone_resolved` is false.

Capstone row, for the current part, using `capstone_resolved` from `get_current_position` and the part's `capstone_completed` from `get_stats`:

- `CLEAR ★` — Capstone resolved and cleared (full bar)
- `SKIPPED ☆` — Capstone resolved and skipped (empty bar)
- `IN PROGRESS` — All four chapters cleared, capstone not resolved, and `CAPSTONE.md` exists in the part's capstone directory (empty bar)
- `READY` — All four chapters cleared, capstone not resolved, and no `CAPSTONE.md` yet (empty bar)
- `LOCKED` — Not all four chapters cleared yet (empty bar)

`{marker}` is `◄── YOU ARE HERE` on the row the learner is on — the current chapter, or the Capstone row once all four chapters are cleared and the capstone isn't resolved — and blank on every other row.

`{capstone_stars}` in STATS shows one symbol per part, in part order (★ cleared, ☆ skipped, ◇ upcoming):

- Earlier parts: ★ if `capstone_completed` is true, otherwise ☆
- The current part: ◇ until `capstone_resolved` is true, then ★ or ☆ the same way
- Later parts: ◇

### Review Queue Display

Each queue item is one concept: list its name.

- If queue is empty, show "Queue empty - great work!"
- If queue has more than 4 items, show first 4 with "+ N more"

### Example with Real Data (Programming Tutorial)

```
╔══════════════════════════════════════════════════════════════════════╗
║  ░█▀█░█▀▄░█▀█░█▀▀░█▀▄░█▀▀░█▀▀░█▀▀                                    ║
║  ░█▀▀░█▀▄░█░█░█░█░█▀▄░█▀▀░▀▀█░▀▀█                                    ║
║  ░▀░░░▀░▀░▀▀▀░▀▀▀░▀░▀░▀▀▀░▀▀▀░▀▀▀                                    ║
╠══════════════════════════════════════════════════════════════════════╣
║  Intermediate Python                            PART II: {name}      ║
╠══════════════════════════════════════════════════════════════════════╣
║                                                                      ║
║  CURRENT POSITION                                                    ║
║  ┌────────────────────────────────────────────────────────────────┐  ║
║  │  ► Chapter 3: Object-Oriented Programming                      │  ║
║  │    Lesson 2: Inheritance                                       │  ║
║  └────────────────────────────────────────────────────────────────┘  ║
║                                                                      ║
║  PART PROGRESS                                                       ║
║  ┌────────────────────────────────────────────────────────────────┐  ║
║  │  Chapter 1  ████████████████████  CLEAR                        │  ║
║  │  Chapter 2  ████████████████████  CLEAR                        │  ║
║  │  Chapter 3  █████████░░░░░░░░░░░  45%    ◄── YOU ARE HERE      │  ║
║  │  Chapter 4  ░░░░░░░░░░░░░░░░░░░░  LOCKED                       │  ║
║  │  Capstone   ░░░░░░░░░░░░░░░░░░░░  LOCKED                       │  ║
║  └────────────────────────────────────────────────────────────────┘  ║
║                                                                      ║
║  STATS                            │  REVIEW QUEUE                    ║
║  ─────────────────────────────────│───────────────────────────────── ║
║  Lessons:     22/48  (46%)        │  4 concepts to review            ║
║  Quizzes Avg: 88%                 │  ┌─────────────────────────────┐ ║
║  Interviews:  6/12                │  │ • list comprehensions       │ ║
║  Capstones:   ★ ◇ ◇               │  │ • dictionary methods        │ ║
║                                   │  │ • exception handling        │ ║
║                                   │  │ • lambda functions          │ ║
║                                   │  └─────────────────────────────┘ ║
╠══════════════════════════════════════════════════════════════════════╣
║                             ▶ CONTINUE ◀                             ║
╚══════════════════════════════════════════════════════════════════════╝
```

---

## Curriculum Tree Format

Display the full curriculum as a tree diagram showing all parts, chapters, and lessons with progress indicators.

### Data Collection

Call `get_curriculum_tree` from the learning-tracker MCP server. It returns a pre-formatted ASCII tree (`{ tree: "..." }`) already annotated with live progress markers.

### Display

Output the `tree` field verbatim. Do not reformat, restructure, or reorder.

Example shape:

```
{TOPIC} - Full Curriculum
══════════════════════════

PART I: {part_name}
├─ Chapter 1: {chapter_name}
│  ├─ ✓ Lesson 1: {lesson_name}
│  ├─ ✓ Lesson 2: {lesson_name}
│  ├─ ► Lesson 3: {lesson_name}  ◄── YOU ARE HERE
│  ├─ ○ Lesson 4: {lesson_name}
│  └─ ○ Mock Interview
├─ Chapter 2: {chapter_name}
│  └─ ...
...
└─ ◇ Capstone Project

PART II: ...
PART III: ...

──────────────────────────
Legend: ✓ cleared  ► current  ○ upcoming  ·  Capstones: ★ cleared  ☆ skipped  ◇ upcoming
```
