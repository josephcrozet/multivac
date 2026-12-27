# Multivac

_A Claude Code Learning System_

```
╔══════════════════════════════════════════════════════════════════════╗
║                                                                      ║
║                   ░█▄░▄█░█░█░█░░▀█▀░█░█░█░█▀█░█▀▀░                   ║
║                   ░█░▀░█░█░█░█░░░█░░█░▀▄▀░█▀█░█░░░                   ║
║                   ░▀░░░▀░▀▀▀░▀▀▀░▀░░▀░░▀░░▀░▀░▀▀▀░                   ║
║                                                                      ║
║                    Learn with AI-guided lessons,                     ║
║           quizzes, mock interviews, and capstone projects            ║
║                                                                      ║
║                      ▶ INSERT TOKEN TO START ◀                       ║
║                           (run /tutorial)                            ║
║                                                                      ║
╚══════════════════════════════════════════════════════════════════════╝
```

Transform Claude Code into a structured learning environment. Pick any topic — Python, JavaScript, French, Chemistry — and get a complete curriculum with progress tracking, spaced repetition, and assessments.

## What You Get

### Structured Curriculum

Every tutorial is organized into **3 parts** (Part I → Part II → Part III), each with **4 chapters** of **4 lessons**. That's 48 lessons total, designed to take you from zero to proficient. Curricula are dynamically generated, so no two are identical — core fundamentals are consistent while advanced topics vary, giving each tutorial a unique perspective.

### Interactive Lessons

Each lesson follows a proven learning flow:

```
┌──────────────────────────────────────────────────────────────────────┐
│  1. THEORY        Claude explains the concept with examples          │
│  2. HANDS-ON      You write code with guidance                       │
│  3. QUIZ          12 questions to test retention                     │
│  4. REVIEW        Socratic dialogue to deepen understanding          │
└──────────────────────────────────────────────────────────────────────┘
```

### Spaced Repetition

Completed lessons enter a review queue. At the start of each new chapter, you can choose to answer quick review questions on past material. Get it right? It's cleared. Get it wrong? It goes back in the queue. This isn't date-based — it works whether you finish in a day or a month.

### Mock Interviews

At the end of each chapter, face an 8-question interview:

**For programming topics:**
- 4 **code writing** challenges (write, implement, create, design)
- 4 **code analysis** questions (debug, refactor, test, or explain)

**For general topics:**
- 4 **knowledge demonstration** questions (explain, describe, apply)
- 4 **analysis** questions (interpret, compare, evaluate, problem-solve)

Write your answers in a scratch file or directly in the chat. Scored 0-5 per question with detailed feedback.

**If you use Claude Code's Manual permission mode:** a separate agent writes and checks each question, and an approval prompt could show you its answer. So that agent can save files and run simple file commands like `mkdir` and `rm` in your tutorial project without asking. You'll still be asked before it runs a script, and the prompt shows only the script's name. Opening the script would spoil the question. Multivac doesn't support the `dontAsk` mode, which refuses the multiple-choice questions it relies on.

### Capstone Projects

Each part ends with a capstone project that synthesizes everything you learned in that part's 4 chapters.

**Programming tutorials:** Build something real with test-driven milestones — tests are written incrementally and run automatically as you complete each milestone, followed by a code review with improvement suggestions. Works with any language and test framework.

**General tutorials:** Complete a substantial written assignment (essay, problem set, composition, analysis) with specific criteria per milestone. Each milestone is checked against its requirements, then reviewed for quality and style.

All capstones are skippable if you'd rather keep learning. Skipped capstones show as ☆ on your completion certificate. Your capstone progress is saved as you go, so you can step away mid-project and resume the same project right where you left off.

### Progress Tracking

Your progress persists across sessions via a local SQLite database. Pick up exactly where you left off, see your stats, and track your improvement over time. Complete the tutorial to earn a final score and rank, from E up to a perfect S+, and a completion certificate with your quiz averages, interview scores, and capstone results.

```
╔══════════════════════════════════════════════════════════════════════╗
║  STATS                            │  REVIEW QUEUE                    ║
║  ─────────────────────────────────│───────────────────────────────── ║
║  Lessons:     22/48  (46%)        │  4 concepts to review            ║
║  Quizzes Avg: 88%                 │  • list comprehensions           ║
║  Interviews:  6/12                │  • dictionary methods            ║
║  Capstones:   1/3                 │  • exception handling            ║
╚══════════════════════════════════════════════════════════════════════╝
```

### Lesson Book

When you set up a tutorial, you can choose to build a book as you go: a record of everything you've covered, for quick review whenever you want to brush up on earlier material. Every lesson is saved as a plain Markdown file in a `book/` folder, so it's available offline and opens in any editor, no Claude session needed. It's organized by part and chapter:

```
book/
└── part-1-foundations/
    └── chapter-2-control-flow/
        ├── 01-conditionals.md
        ├── 02-loops.md
        ├── 03-loop-control.md
        ├── 04-comprehensions.md
        └── interview.md
```

Each lesson file keeps the theory exactly as it was taught, your exercise solutions with the feedback you got, your quiz with the correct answers and explanations, and the Socratic discussion. Each chapter's mock interview is saved alongside its lessons. Ask Claude to revisit a lesson and it shows you the saved version rather than re-teaching it from scratch.

## Installation

### Quick Install (Recommended)

```bash
curl -fsSL https://raw.githubusercontent.com/josephcrozet/multivac/main/install.sh | bash
```

### Manual Install

```bash
git clone https://github.com/josephcrozet/multivac
cd multivac
./install.sh
```

The installer will:
- Install the MCP server and build it
- Install skills, prompts, agents, and hooks to `~/.claude/`
- Install the `multivac` command to `~/.local/bin/`

If `~/.local/bin` isn't in your PATH, the installer will show you how to add it.

## Quick Start

```bash
multivac python
cd ~/multivac/python && claude
```

This:
1. Creates a tutorial project at `~/multivac/python/`
2. You launch Claude Code in the project directory
3. When prompted, approve the MCP server — this enables progress tracking and is required for tutorials to work. If you declined it, run `claude mcp reset-project-choices` in the project folder, then start Claude Code again and approve it.
4. Claude will offer to start your tutorial automatically (or run `/tutorial` manually)

Claude generates a full curriculum on the fly and guides you through it.

For programming topics, Claude checks your setup first: the language, or the database or shell for a topic like SQL or Bash. If the topic can be taught in more than one language, like Kafka or an API, you pick the language first. If the exercises need a service or an account, like a Kafka broker or an API key, you'll be asked how you want to run it or what you have access to. A key always stays in an environment variable you set yourself; you never paste one into the chat. If it's missing, you'll get install instructions. If it's much older than the current release, you'll be asked whether to upgrade or learn the version you have, and the course teaches that version throughout, so every example runs on your machine.

### Other Examples

```bash
multivac                            # Creates ~/multivac/tutorial/
multivac javascript                 # Creates ~/multivac/javascript/
multivac french                     # Creates ~/multivac/french/ (general tutorial)
multivac 'organic chemistry'        # Creates ~/multivac/organic-chemistry/
multivac python --new               # Creates ~/multivac/python-2 if python exists
multivac python --launch            # Creates project and opens Claude Code
multivac rust --dir ~/Desktop       # Creates ~/Desktop/rust/ (one-time override)
multivac upgrade                    # Upgrades project in current directory
multivac upgrade ~/multivac/python  # Upgrades a specific project
```

### Continuing a Tutorial

Just run the same command again:

```bash
multivac python
# "Found tutorial: python (Python)"
# [c]ontinue this tutorial
# [n]ew tutorial (creates python-2, python-3, etc.)
# [q]uit
```

Finished a tutorial? Repeating the same topic and level generates a fresh curriculum — same foundations, different advanced material. Great for reinforcement or exploring topics you didn't cover the first time.

## How It Works (For the Curious)

This project demonstrates Claude Code's extensibility:

| Feature             | Implementation                                     |
| ------------------- | -------------------------------------------------- |
| Progress tracking   | MCP server with SQLite database                    |
| `/tutorial` skill   | Skill that loads session.md                        |
| `/quiz` skill       | Batched multiple-choice questions (3 prompts of 4) |
| `/interview` skill  | Mock interview: the main agent conducts; the `interview-author` subagent writes and verifies the questions |
| Capstone tests      | PreToolUse hook that runs your test suite          |
| Auto-prompt         | SessionStart hook offers to start/continue         |
| `/menu` skill       | Pause menu for progress, curriculum, restart       |
| Token management    | Run `/clear` at chapter boundaries to reset context|
| Project upgrades    | Version stamp in CLAUDE.md, auto-detected on start |

### File Structure

```
~/.claude/
├── agents/
│   └── interview-author.md     # Subagent that writes and verifies interview questions
├── skills/                     # Each is <name>/SKILL.md, typed as /<name>
│   ├── quiz/                   # /quiz - 12 MC questions in 3 batches
│   ├── menu/                   # /menu - pause menu (progress, curriculum, restart)
│   ├── interview/              # /interview - mock interview (8 questions, scratch file)
│   └── tutorial/               # /tutorial - start or resume a tutorial
├── hooks/
│   ├── capstone-test-runner.sh # Runs tests on capstone todo completion
│   ├── compact-recovery.sh     # Recovers state after context compaction
│   └── session-greeting.sh     # Offers to start/continue tutorial on session start
├── prompts/
│   └── session.md              # Full tutorial session instructions
└── mcp-servers/
    └── learning-tracker/       # SQLite-backed progress tracking

~/.local/bin/
└── multivac                    # CLI command to create tutorial projects

~/multivac/                     # Your tutorial projects (created by multivac command)
├── python/
│   ├── .mcp.json               # MCP server config
│   ├── .claude/settings.json   # Hook config
│   ├── .multivac/
│   │   ├── learning.db         # Tutorial progress (SQLite)
│   │   ├── current-info.md     # Verified version/API info cache
│   │   ├── curriculum.md       # Curriculum tree snapshot
│   │   └── tmp/                # Hidden scratch for verification (throwaway)
│   └── CLAUDE.md               # Tutorial mode marker
└── javascript/
    └── ...
```

### MCP Server Tools

| Tool                   | Purpose                                  |
| ---------------------- | ---------------------------------------- |
| `create_tutorial`      | Generate a new curriculum                |
| `get_tutorial`         | Full nested structure + stats (~13k tokens); not used in normal flow — full-export/debug escape hatch |
| `get_tutorial_metadata`| Lightweight check for status, type, difficulty |
| `get_chapter`          | Get one chapter with lessons → concepts and its results (for chapter screens and interviews) |
| `get_lesson`           | Get one lesson with its concepts (for teaching a lesson) |
| `get_part`             | Get one part with chapters → lessons → concepts (for capstone design) |
| `get_chapter_progress` | Pre-formatted progress view for one chapter |
| `get_stats`            | Aggregate stats (overall + per-part) and the final score and rank, for completion/progress screens |
| `get_curriculum_tree`  | Pre-formatted ASCII curriculum tree with live progress markers |
| `get_preferences`      | Get user preferences (book, language of instruction, versions taught, programming language, exercise resources) |
| `update_preferences`   | Update one or more preferences           |
| `start_tutorial`       | Begin a tutorial                         |
| `get_current_position` | Current lesson/chapter/part and section + type + difficulty + boundary facts |
| `complete_lesson`      | Mark current lesson done + queue for review (pointer stays put) |
| `advance_section`      | Move the current lesson to its next section |
| `advance_position`     | Move the pointer to the next lesson      |
| `log_quiz_result`      | Record quiz scores                       |
| `get_interview`        | The current chapter's interview: plan, scores so far, best total |
| `plan_interview`       | Store an interview's 8-slot plan before its questions are written |
| `retake_interview`     | Start a finished interview again, keeping the best total |
| `log_interview_answer` | Record one answer's score as it's graded |
| `log_interview_result` | Record the interview's best total (one per chapter) |
| `log_capstone_result`  | Record capstone result (done/skipped)    |
| `get_review_queue`     | Get concepts waiting for review          |
| `log_review_result`    | Mark review correct/incorrect            |
| `restart_tutorial`     | Archive this run and start the same curriculum over |
| `list_archives`        | List the archived runs of this tutorial  |
| `restore_archive`      | Swap an archived run back in, archiving the current one |

## Requirements

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
- [Node.js](https://nodejs.org/) 26+

## Any Topic

Multivac works with any subject — Python, French, Chemistry, you name it. The system automatically adapts based on your topic: programming tutorials get code-focused interviews and test-driven capstones, while other topics get knowledge-focused interviews and criteria-based capstones. You just pick a topic and start learning.

### A Note on General Topics

Programming tutorials have a built-in safety net: code either runs or it doesn't. Errors surface quickly.

General topics (languages, sciences, humanities) don't have this feedback loop. While the tutor is instructed to verify specific technical claims (terminology, formulas, linguistic rules) against authoritative sources, some errors may still slip through. If you're learning a topic where precision matters, cross-reference key facts with trusted sources.

## License

MIT
