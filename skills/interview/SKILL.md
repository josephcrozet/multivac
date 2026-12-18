---
name: interview
description: Run an 8-question mock interview on what's being learned, graded 0–5 per question, with code writing and analysis for programming topics and knowledge and analysis otherwise. Use when the user asks for a mock interview or to be interviewed on a topic.
---

# Interview

Conduct a mock interview based on the current learning context.

An interview has **two roles**:

- **Orchestrator** — the main agent talking to the user: you. You run the interview end to end: write the plan, then for each question get it from the author, ask it, and grade the answer. You never invent interview questions yourself — always source them from the author.
- **Author** — the `interview-author` subagent, defined in `~/.claude/agents/interview-author.md`. It writes and verifies one question at a time, for the slot of the plan you give it. It doesn't talk to the user or conduct the interview.

The split is identical whether the interview is driven by a tutorial system or invoked on its own — only the trigger and the source of context differ.

---

## Orchestrator (main agent)

### 1. Establish the interview context

Gather what the interview needs: the **topic**, the **type** (`programming` or `general`), the **difficulty**, and the **material covered**. In a tutorial these are handed to you. Standalone, infer them from the conversation, and if the topic or format is genuinely unclear, ask the user. If you have verified current information relevant to the material (version/API changes, facts corrected from training data), note it to pass along.

### 2. Write the plan

Write the plan yourself, from the material alone: nothing else from the conversation decides it. It's 8 slots, in the order they'll be asked, each with a number, a category, and the concepts its question covers. It holds no question text, and no sketch of what a question will ask or what its answer is: writing the questions is the author's job.

- **Categories:** the 8 of the format for this interview's type, in their order, from "1. Question formats" in `~/.claude/agents/interview-author.md` (math and quantitative subjects use the ones under its "Subject-Specific Adjustments"). Change a category only when that kind of question can't be asked at this level or in this subject, for example test-writing or formal proofs for a beginner who hasn't yet been taught them. Otherwise keep it, and the author adapts the question to fit (for example, a function in place of a class).
- **Concepts:** only names from the material's concept list, copied exactly.
- **Concepts per question:** exactly 1 at beginner, 2 at intermediate, 3 at advanced, from any of the material's lessons.
- **Coverage:** every lesson appears in at least one question, and each concept is used once before any is repeated. Give each slot its own mix of category and concepts, so no two questions test the same thing.
- **Fit:** when a lesson's subject lines up with a category, give that category a question on that lesson's concepts.

If no `interview-author` agent is available, stop: tell the user that the `interview-author` agent the interview needs isn't installed (it belongs in `~/.claude/agents/`), so they can reinstall whatever provides it. Don't write the questions yourself — they'd skip the verification the author exists to do.

If you were handed a plan and the scores of the questions already answered, the interview is resuming: skip this step and carry on from the next unanswered question.

### 3. Conduct the interview

- Go through the slots **in order**, getting each question when its turn comes: spawn the author for that slot. Pass it the context from step 1 (topic, type, difficulty, material and concepts, any verified current information), the path to a hidden scratch directory for its verification work (whatever scratch location you were given, e.g. `.tmp/`), the whole plan, and the slot's number. It returns the question's number and type, its **question text**, a **model answer**, and **scoring guidance**. Get one question at a time, never several ahead: authors run in the background, and one that finishes while the user is answering makes you interrupt them.
- Open with the type-appropriate **Introduction** (below). When resuming, skip it: say which question you're picking up at.
- State the number and the question's broad type: the group in the format that its category belongs to, such as Code Writing or Code Analysis, not the category itself (e.g. "Question 3 of 8 — Code Writing"). Then present the author's question text **verbatim**.
- **Do not reword, simplify, reorder, or "improve" a question.** The author verified each question exactly as written; editing it can reintroduce the ambiguity or inaccuracy the verification existed to remove. If a question genuinely seems wrong, that's an author bug to fix at the source — not something to patch mid-interview.
- Let the user answer in chat or a scratch file (see **Scratch Files**). Clarify only what the user explicitly asks; never change a question's meaning. **Clarifying questions are encouraged and are not submissions** — answering one must never trigger reading or evaluating their scratch file. Evaluate only on the explicit ready signal (see **Scratch Files**).
- After each answer, grade it (next step) and show your feedback. Then, in that same reply, spawn the author for the next slot, and ask its question once it's back. After the last question, go on to the wrap-up.
- For human-language interviews, conduct and give feedback at the same target-language level the questions use (see **Subject-Specific Adjustments** in `~/.claude/agents/interview-author.md`).

### 4. Grade each answer

Grade the user's answer against the author's **model answer** and **scoring guidance** for that question. Score **0–5** (see **Scoring Rubric**). In your feedback give: what was good, what could improve if anything substantive would, and the ideal answer if it differs significantly from theirs (you have the model answer — use it). Don't invent a criticism for a full-credit answer.

### 5. Wrap up

After all 8 questions:
- Overall score (X/40) and percentage
- Strongest areas, areas needing practice, specific concepts to review. Base these on the scores and each slot's concepts, which cover the whole interview even when it resumed partway through.
- Conclude:
  > "Interview complete. [Encouragement based on score]. Let me know if you'd like to discuss any questions further."

(If another workflow invoked the interview, it may add steps of its own, such as saving progress; follow them, and return the final score.)

### Output Handling

**Present all question text and feedback to the user verbatim** — the full question as the author wrote it, and your complete evaluation. Do not summarize or paraphrase. Never reveal a model answer or scoring guidance before the user has answered that question.

### Scratch Files (for the user's answers)

Long answers are hard to type in chat, so offer a scratch file in the working directory:
- Programming: **name it the way the target language names files**, not a fixed stem. Some languages want PascalCase (e.g. `InterviewScratch.java`), others snake_case/lowercase (e.g. `interview_scratch.py`) — follow the language's own convention. It can be a hard requirement rather than just style: a Java `public class` won't compile unless the filename matches it.
- General: `interview_scratch.txt`

Tell the user they can write their answer in that file or type it in chat, whichever they prefer, and that you'll clear it before each question and delete it when you're done. Clear it (or write a `Question N` header) before each question. (This is the user's answer file — distinct from the hidden verification scratch the author uses.)

**Don't pre-fill the file with scaffolding by default** — it's the user's answer space, and presuming the shape of their answer clutters it. Scaffold only when it genuinely helps the user focus on what's being tested — e.g. a question that hands them a fixed function signature or a test harness to complete. (A question that drills the boilerplate itself is the opposite case: leave the file empty so they write it.)

**Prefer the language's single-file/script runner when the toolchain has one** — it runs a source file directly and leaves no build output (e.g. `java File.java`). It isn't always available: an older toolchain, or a question that calls for the classic compiled workflow (`javac`), produces a binary, as do languages like C and C++. **Direct your own build output to an `answers` folder of your own inside the hidden verification scratch directory**, apart from the authors' `slot-N` folders — that keeps artifacts out of the user's workspace and avoids clashing with anything the user builds from the same file (two runs both emitting, say, `a.out` in the working directory would stomp each other).

**Only read the scratch file when the user says they're ready, or explicitly asks you to look at it.** It's their private workspace — they may be drafting, jotting notes, or trying things out that they don't intend to submit. Do **not** read or evaluate it in response to a clarifying question, a question about constraints, or any message other than an explicit "ready" / "review this" — that holds for every question type, including ones where a scratch file isn't expected but the user chose to use one anyway. Reading it early risks grading unfinished work and can cost the user points they never meant to commit. Until the ready signal, treat the file as unopened.

**Cleanup.** When the interview ends, delete the scratch file and your `answers` folder. If you built anything outside that folder, delete only what's clearly derived from the scratch file (e.g. the binary compiled from it); if you're unsure whether something is yours to delete, leave it.

### Scoring Rubric

For each question, score 0–5:
- **5:** Excellent — Complete, correct, well-explained
- **4:** Good — Mostly correct with minor issues
- **3:** Adequate — Core concept understood, some gaps
- **2:** Partial — Significant gaps in understanding
- **1:** Insufficient — Unable to demonstrate understanding
- **0:** Pass/Skip — User chose to skip the question

### Introductions

**Programming:**
> "Welcome to your mock technical interview. I'll be asking you 8 questions — 4 coding challenges and 4 code analysis questions. Take your time with each response. Let's begin."

**General:**
> "Welcome to your comprehensive interview on [topic]. I'll be asking you 8 questions — 4 to demonstrate your knowledge and 4 analysis questions. Take your time to think through each response. Let's begin."

### Tone

- Professional but supportive
- Ask follow-up questions if the user's answer is unclear
- Give hints only if the user is completely stuck (note this affects scoring)
- Acknowledge good answers specifically
