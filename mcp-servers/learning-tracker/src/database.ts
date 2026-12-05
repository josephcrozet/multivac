import initSqlJs from 'sql.js';
import { basename, dirname, join } from 'path';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';

// ---------------------------------------------------------------------------
// SQLite adapter — wraps sql.js (WASM) with a better-sqlite3-compatible API
// ---------------------------------------------------------------------------
// Using WASM-based SQLite eliminates native module compilation, so the MCP
// server works on any OS, architecture, and Node.js version without rebuilds.
// ---------------------------------------------------------------------------

class SqliteAdapter {
  private db: any;
  // Where changes are saved; null for a database that's only read in memory.
  private dbPath: string | null;
  private inTransaction = false;

  private constructor(db: any, dbPath: string | null) {
    this.db = db;
    this.dbPath = dbPath;
  }

  // sql.js, loaded once by open(). Everything after that is synchronous, so a tool call that
  // changes the database runs to the end before another call starts.
  private static SQL: any;

  static async open(dbPath: string): Promise<SqliteAdapter> {
    SqliteAdapter.SQL ??= await initSqlJs();
    if (existsSync(dbPath)) {
      const buffer = readFileSync(dbPath);
      return new SqliteAdapter(new SqliteAdapter.SQL.Database(buffer), dbPath);
    }
    return new SqliteAdapter(new SqliteAdapter.SQL.Database(), dbPath);
  }

  // Open a database file in memory. Changes to it are never saved, so it can be read, and
  // migrated to read it, without touching the file.
  static openInMemory(path: string): SqliteAdapter {
    return new SqliteAdapter(new SqliteAdapter.SQL.Database(readFileSync(path)), null);
  }

  // Take over another database's contents and save them here.
  replaceWith(other: SqliteAdapter): void {
    this.db = other.db;
    this.save();
  }

  // Write a copy of the database as it stands to another file.
  saveCopy(path: string): void {
    writeFileSync(path, Buffer.from(this.db.export()));
  }

  private save(): void {
    if (!this.inTransaction && this.dbPath) {
      writeFileSync(this.dbPath, Buffer.from(this.db.export()));
    }
  }

  exec(sql: string): void {
    this.db.exec(sql);
    this.save();
  }

  pragma(pragmaStr: string): any[] {
    const results = this.db.exec(`PRAGMA ${pragmaStr}`);
    if (results.length === 0) return [];
    return results[0].values.map((row: any[]) => {
      const obj: Record<string, any> = {};
      results[0].columns.forEach((col: string, i: number) => obj[col] = row[i]);
      return obj;
    });
  }

  prepare(sql: string) {
    const adapter = this;
    return {
      get(...params: any[]): any {
        const stmt = adapter.db.prepare(sql);
        try {
          if (params.length) stmt.bind(params);
          if (stmt.step()) {
            return stmt.getAsObject();
          }
          return undefined;
        } finally {
          stmt.free();
        }
      },
      all(...params: any[]): any[] {
        const stmt = adapter.db.prepare(sql);
        try {
          if (params.length) stmt.bind(params);
          const results: any[] = [];
          while (stmt.step()) {
            results.push(stmt.getAsObject());
          }
          return results;
        } finally {
          stmt.free();
        }
      },
      run(...params: any[]) {
        adapter.db.run(sql, params);
        const lastId = adapter.db.exec('SELECT last_insert_rowid()');
        const changes = adapter.db.exec('SELECT changes()');
        adapter.save();
        return {
          lastInsertRowid: (lastId[0]?.values[0]?.[0] ?? 0) as number,
          changes: (changes[0]?.values[0]?.[0] ?? 0) as number,
        };
      },
    };
  }

  transaction<T>(fn: () => T): () => T {
    return () => {
      this.inTransaction = true;
      this.db.exec('BEGIN TRANSACTION');
      try {
        const result = fn();
        this.db.exec('COMMIT');
        this.inTransaction = false;
        this.save();
        return result;
      } catch (e) {
        this.db.exec('ROLLBACK');
        this.inTransaction = false;
        throw e;
      }
    };
  }
}

// Data directory must be set via MULTIVAC_DATA_DIR environment variable
// This is set by the local .mcp.json in each tutorial project
const DATA_DIR = process.env.MULTIVAC_DATA_DIR;
if (!DATA_DIR) {
  throw new Error(
    'MULTIVAC_DATA_DIR environment variable not set. ' +
    'This MCP server should be configured via a tutorial project created with the `multivac` command.'
  );
}
const DB_PATH = join(DATA_DIR, 'learning.db');

// Ensure data directory exists
if (!existsSync(DATA_DIR)) {
  mkdirSync(DATA_DIR, { recursive: true });
}

const db = await SqliteAdapter.open(DB_PATH);

// ---------------------------------------------------------------------------
// Schema migrations
// ---------------------------------------------------------------------------
// Handles upgrades for users who installed an earlier version of Multivac.
// Each migration bumps the version by 1 and makes the necessary schema changes.
//
// To add a migration:
// 1. Increment CURRENT_SCHEMA_VERSION
// 2. Add a new block: if (currentVersion < N) { ... }
// 3. Use columnExists() helper for safe ALTER TABLE additions
// ---------------------------------------------------------------------------

const CURRENT_SCHEMA_VERSION = 5;

// The four sections of a lesson, in the order they're taught.
export type Section = 'theory' | 'exercise' | 'quiz' | 'socratic';
const SECTIONS: Section[] = ['theory', 'exercise', 'quiz', 'socratic'];
const CURRENT_SECTION_COLUMN =
  "current_section TEXT NOT NULL DEFAULT 'theory' CHECK (current_section IN ('theory', 'exercise', 'quiz', 'socratic'))";

// One row per concept to review. lesson_id is kept so a round can take one item per lesson.
const REVIEW_QUEUE_COLUMNS = `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tutorial_id INTEGER NOT NULL,
    lesson_id INTEGER NOT NULL,
    concept_id INTEGER NOT NULL,
    position INTEGER NOT NULL,
    added_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (tutorial_id) REFERENCES tutorials(id) ON DELETE CASCADE,
    FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE,
    FOREIGN KEY (concept_id) REFERENCES concepts(id) ON DELETE CASCADE,
    UNIQUE(tutorial_id, concept_id)
  `;

// The concepts a completed lesson puts in the review queue: every concept missed on its quiz,
// across all attempts, or, if none were, one picked at random. The server picks rather than the
// model, which doesn't choose randomly when asked to.
function reviewItemsFor(lessonId: number, conn: SqliteAdapter = db): number[] {
  const conceptIds = (conn.prepare('SELECT id FROM concepts WHERE lesson_id = ? ORDER BY id').all(lessonId) as { id: number }[]).map(c => c.id);
  const quiz = conn.prepare('SELECT missed_concepts FROM quiz_results WHERE lesson_id = ? LIMIT 1').get(lessonId) as
    { missed_concepts: string | null } | undefined;
  const missed = new Set<number>(quiz?.missed_concepts ? JSON.parse(quiz.missed_concepts) : []);
  const missedHere = conceptIds.filter(id => missed.has(id));
  if (missedHere.length > 0) return missedHere;
  return conceptIds.length > 0 ? [conceptIds[Math.floor(Math.random() * conceptIds.length)]] : [];
}

// The tables a database needs, created where missing.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tutorials (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT,
    type TEXT DEFAULT 'general' CHECK (type IN ('general', 'programming')),
    difficulty_level TEXT DEFAULT 'beginner' CHECK (difficulty_level IN ('beginner', 'intermediate', 'advanced')),
    completed INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    completed_at TEXT,
    preferences TEXT DEFAULT '{}',
    final_score TEXT
  );

  CREATE TABLE IF NOT EXISTS parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tutorial_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    difficulty INTEGER NOT NULL CHECK (difficulty BETWEEN 1 AND 3),
    completed INTEGER DEFAULT 0,
    sort_order INTEGER NOT NULL,
    FOREIGN KEY (tutorial_id) REFERENCES tutorials(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS chapters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    completed INTEGER DEFAULT 0,
    sort_order INTEGER NOT NULL,
    FOREIGN KEY (part_id) REFERENCES parts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS lessons (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    completed INTEGER DEFAULT 0,
    sort_order INTEGER NOT NULL,
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS concepts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lesson_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT,
    FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS review_queue (${REVIEW_QUEUE_COLUMNS});

  CREATE TABLE IF NOT EXISTS quiz_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lesson_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    total INTEGER NOT NULL,
    missed_concepts TEXT,
    completed_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS interview_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id INTEGER NOT NULL,
    score INTEGER NOT NULL,
    total INTEGER NOT NULL,
    notes TEXT,
    completed_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
  );

  -- The interview in progress for a chapter: the plan of 8 slots, the scores so far, and the
  -- best total of any finished attempt. The row goes once the interview is resolved, when
  -- interview_results holds the score.
  CREATE TABLE IF NOT EXISTS interview_progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id INTEGER NOT NULL UNIQUE,
    plan TEXT,
    scores TEXT NOT NULL DEFAULT '[]',
    best_score INTEGER,
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS capstone_results (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    part_id INTEGER NOT NULL,
    completed INTEGER DEFAULT 0,
    notes TEXT,
    completed_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (part_id) REFERENCES parts(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS progress (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    tutorial_id INTEGER NOT NULL UNIQUE,
    current_lesson_id INTEGER,
    ${CURRENT_SECTION_COLUMN},
    status TEXT DEFAULT 'not_started' CHECK (status IN ('not_started', 'in_progress', 'completed')),
    started_at TEXT,
    updated_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY (tutorial_id) REFERENCES tutorials(id) ON DELETE CASCADE,
    FOREIGN KEY (current_lesson_id) REFERENCES lessons(id) ON DELETE SET NULL
  );

  CREATE INDEX IF NOT EXISTS idx_parts_tutorial ON parts(tutorial_id);
  CREATE INDEX IF NOT EXISTS idx_chapters_part ON chapters(part_id);
  CREATE INDEX IF NOT EXISTS idx_lessons_chapter ON lessons(chapter_id);
  CREATE INDEX IF NOT EXISTS idx_concepts_lesson ON concepts(lesson_id);
  CREATE INDEX IF NOT EXISTS idx_review_queue_tutorial ON review_queue(tutorial_id);
  CREATE INDEX IF NOT EXISTS idx_review_queue_position ON review_queue(tutorial_id, position);
`;

// Bring a database up to the current schema: migrate one an earlier version made, then create
// any tables it lacks. It runs on the project's database at startup, and on an archived run's
// database when it's read or restored, since an archive keeps the schema of the version that
// made it.
function prepareSchema(conn: SqliteAdapter): void {
  conn.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER NOT NULL
    )
  `);
  const versionRow = conn.prepare('SELECT version FROM schema_version LIMIT 1').get() as { version: number } | undefined;
  const currentVersion = versionRow?.version ?? 0;
  const tableExists = (table: string): boolean =>
    !!conn.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const columnExists = (table: string, column: string): boolean =>
    (conn.pragma(`table_info(${table})`) as { name: string }[]).some(col => col.name === column);

  if (currentVersion < CURRENT_SCHEMA_VERSION) {
    conn.transaction(() => {
      // Migration 0 -> 1: baseline schema (v0.1.0)
      // No changes needed — this just sets the initial version marker.
      // All v0.1.0 databases are created with the full schema.

      // Migration 1 -> 2: the section pointer within the current lesson. A new database has no
      // progress table yet; SCHEMA, applied after the migrations, creates it with the column.
      if (currentVersion < 2 && tableExists('progress') && !columnExists('progress', 'current_section')) {
        conn.exec(`ALTER TABLE progress ADD COLUMN ${CURRENT_SECTION_COLUMN}`);
      }

      // Migration 2 -> 3: the final score, frozen when the tutorial is completed.
      if (currentVersion < 3 && tableExists('tutorials') && !columnExists('tutorials', 'final_score')) {
        conn.exec('ALTER TABLE tutorials ADD COLUMN final_score TEXT');
      }

      // Migration 3 -> 4: the review queue holds concepts, not lessons. Each queued lesson becomes
      // its review items, in the same queue order. SQLite can't change a UNIQUE constraint in
      // place, so the table is rebuilt.
      if (currentVersion < 4 && tableExists('review_queue') && !columnExists('review_queue', 'concept_id')) {
        const queued = conn.prepare('SELECT tutorial_id, lesson_id, added_at FROM review_queue ORDER BY position').all() as
          { tutorial_id: number; lesson_id: number; added_at: string }[];
        conn.exec(`ALTER TABLE review_queue RENAME TO review_queue_v3; CREATE TABLE review_queue (${REVIEW_QUEUE_COLUMNS});`);
        const insert = conn.prepare('INSERT INTO review_queue (tutorial_id, lesson_id, concept_id, position, added_at) VALUES (?, ?, ?, ?, ?)');
        let position = 0;
        for (const row of queued) {
          for (const conceptId of reviewItemsFor(row.lesson_id, conn)) insert.run(row.tutorial_id, row.lesson_id, conceptId, ++position, row.added_at);
        }
        conn.exec('DROP TABLE review_queue_v3');
      }

      // Migration 4 -> 5: interview_progress, a new table, which SCHEMA creates.

      if (versionRow) {
        conn.prepare('UPDATE schema_version SET version = ?').run(CURRENT_SCHEMA_VERSION);
      } else {
        conn.prepare('INSERT INTO schema_version (version) VALUES (?)').run(CURRENT_SCHEMA_VERSION);
      }
    })();
  }

  conn.exec(SCHEMA);
}

prepareSchema(db);

// Types
export interface Preferences {
  book: boolean;
  language: string;
  // Programming tutorials only: the versions the course teaches, chosen at setup, one entry per
  // tool (e.g. ["Kafka 4.1", "Python 3.14"]). Null until set.
  teaching_target: string[] | null;
  // The programming language exercises are written in, for a topic that doesn't decide it
  // (Kafka, an API). Distinct from `language`, which is the language of instruction.
  programming_language: string | null;
  // What the learner's hands-on work can use beyond the toolchain (Docker, a cloud project, an
  // API key). Never the secrets themselves. Null until asked; an update replaces the whole list.
  exercise_resources: string[] | null;
}

const DEFAULT_PREFERENCES: Preferences = { book: false, language: 'en', teaching_target: null, programming_language: null, exercise_resources: null };

function parsePreferences(raw: string | null): Preferences {
  try {
    return { ...DEFAULT_PREFERENCES, ...JSON.parse(raw || '{}') };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

const ROMAN_NUMERALS = ['I', 'II', 'III'];

interface CurriculumTreeChapter {
  sort_order: number;
  name: string;
  lessons: { id: number; sort_order: number; name: string; completed: boolean }[];
  has_interview: boolean;
}

interface CurriculumTreePart {
  name: string;
  chapters: CurriculumTreeChapter[];
  capstone: 'completed' | 'skipped' | 'upcoming';
}

// The same capstone symbols the Victory Screen, certificate, and progress screen use.
const CAPSTONE_MARKERS = { completed: '★', skipped: '☆', upcoming: '◇' } as const;

function formatCurriculumTree(
  tutorialName: string,
  parts: CurriculumTreePart[],
  currentLessonId: number | null,
): string {
  const lines: string[] = [];
  const header = `${tutorialName} - Full Curriculum`;
  lines.push(header);
  lines.push('═'.repeat(header.length));
  lines.push('');

  const here = '  ◄── YOU ARE HERE';

  parts.forEach((part, partIdx) => {
    lines.push(`PART ${ROMAN_NUMERALS[partIdx]}: ${part.name}`);
    let capstoneIsCurrent = false;

    part.chapters.forEach((chapter, chapterIdx) => {
      lines.push(`├─ Chapter ${chapter.sort_order}: ${chapter.name}`);

      chapter.lessons.forEach((lesson) => {
        const isCurrent = !lesson.completed && lesson.id === currentLessonId;
        const marker = lesson.completed ? '✓' : isCurrent ? '►' : '○';
        lines.push(`│  ├─ ${marker} Lesson ${lesson.sort_order}: ${lesson.name}${isCurrent ? here : ''}`);
      });

      // Once the pointer's lesson is the chapter's last and it's done, the learner is on the
      // boundary work after it: the chapter's interview, then, at the part's end, its capstone.
      const lastLesson = chapter.lessons[chapter.lessons.length - 1];
      const atBoundary = lastLesson?.id === currentLessonId && lastLesson.completed;
      const interviewIsCurrent = atBoundary && !chapter.has_interview;
      if (atBoundary && chapter.has_interview && chapterIdx === part.chapters.length - 1 && part.capstone === 'upcoming') {
        capstoneIsCurrent = true;
      }
      const interviewMarker = chapter.has_interview ? '✓' : interviewIsCurrent ? '►' : '○';
      lines.push(`│  └─ ${interviewMarker} Mock Interview${interviewIsCurrent ? here : ''}`);
    });

    const capstoneMarker = capstoneIsCurrent ? '►' : CAPSTONE_MARKERS[part.capstone];
    lines.push(`└─ ${capstoneMarker} Capstone Project${capstoneIsCurrent ? here : ''}`);
    lines.push('');
  });

  lines.push('──────────────────────────');
  lines.push('Legend: ✓ cleared  ► current  ○ upcoming  ·  Capstones: ★ cleared  ☆ skipped  ◇ upcoming');

  return lines.join('\n');
}

interface ChapterProgressInput {
  part_sort_order: number;
  chapter_sort_order: number;
  chapter_name: string;
  lessons: { sort_order: number; name: string; completed: boolean; current_section: Section | null }[];
  interview_resolved: boolean;
}

// How far through a lesson the learner is, from 0 to 1: the share of its sections finished.
// Only the current lesson can be part-way through, since the pointer can't leave a lesson
// until it's completed; every other lesson is either done or not begun.
function lessonProgress(lesson: { completed: boolean; current_section: Section | null }): number {
  if (lesson.completed) return 1;
  return lesson.current_section ? SECTIONS.indexOf(lesson.current_section) / SECTIONS.length : 0;
}

function progressBar(progress: number): string {
  const filled = Math.round(progress * 10);
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)} ${String(Math.round(progress * 100)).padStart(3)}%`;
}

function formatChapterProgress(chapter: ChapterProgressInput): string {
  const items = [
    ...chapter.lessons.map(l => ({ label: `Lesson ${l.sort_order}: ${l.name}`, progress: lessonProgress(l), hasBar: true })),
    { label: 'Mock Interview', progress: chapter.interview_resolved ? 1 : 0, hasBar: false },
  ];
  // The first item not yet done, from completion state rather than the position pointer.
  const nextIndex = items.findIndex(item => item.progress < 1);
  const width = Math.max(...items.map(item => item.label.length));

  const lines = [
    `PART ${ROMAN_NUMERALS[chapter.part_sort_order - 1]} · Chapter ${chapter.chapter_sort_order}: ${chapter.chapter_name}`,
  ];
  items.forEach((item, i) => {
    const marker = item.progress === 1 ? '✓' : i === nextIndex ? '►' : '○';
    const bar = item.hasBar && item.progress > 0 ? progressBar(item.progress) : '';
    const note = i !== nextIndex ? '' : item.progress > 0 ? '◄── in progress' : '◄── up next';
    const suffix = [bar, note].filter(Boolean).join('  ');
    lines.push(`  ${marker} ${suffix ? item.label.padEnd(width + 3) + suffix : item.label}`);
  });
  return lines.join('\n');
}

export interface Tutorial {
  id: number;
  name: string;
  description: string | null;
  type: 'programming' | 'general';
  difficulty_level: 'beginner' | 'intermediate' | 'advanced';
  completed: boolean;
  created_at: string;
  completed_at: string | null;
  preferences: Preferences;
}

export interface Part {
  id: number;
  tutorial_id: number;
  name: string;
  difficulty: 1 | 2 | 3;
  completed: boolean;
  sort_order: number;
}

export interface Chapter {
  id: number;
  part_id: number;
  name: string;
  description: string | null;
  completed: boolean;
  sort_order: number;
}

export interface Lesson {
  id: number;
  chapter_id: number;
  name: string;
  description: string | null;
  completed: boolean;
  sort_order: number;
}

export interface Concept {
  id: number;
  lesson_id: number;
  name: string;
  description: string | null;
}

export interface ReviewQueueItem {
  id: number;
  tutorial_id: number;
  lesson_id: number;
  concept_id: number;
  position: number;
  added_at: string;
}

export interface QuizResult {
  id: number;
  lesson_id: number;
  score: number;
  total: number;
  missed_concepts: string | null;
  completed_at: string;
}

export interface InterviewResult {
  id: number;
  chapter_id: number;
  score: number;
  total: number;
  notes: string | null;
  completed_at: string;
}

// A mock interview has 8 questions, each scored 0–5, for a total out of 40.
export const INTERVIEW_QUESTIONS = 8;
export const INTERVIEW_QUESTION_MAX = 5;
export const INTERVIEW_TOTAL = INTERVIEW_QUESTIONS * INTERVIEW_QUESTION_MAX;

// One planned question: what it asks and what it covers, but not its text. The question is
// written when its slot comes up, so a stored plan never holds questions or answers.
export interface InterviewSlot {
  category: string;
  concepts: string[];
}

export interface InterviewState {
  chapter_id: number;
  resolved: boolean;
  plan: InterviewSlot[] | null;
  scores: number[];
  answered: number;
  finished: boolean;
  best_score: number | null;
  result: { score: number; total: number } | null;
}

export interface CapstoneResult {
  id: number;
  part_id: number;
  completed: boolean;
  notes: string | null;
  completed_at: string;
}

export interface Progress {
  id: number;
  tutorial_id: number;
  current_lesson_id: number | null;
  current_section: Section;
  status: 'not_started' | 'in_progress' | 'completed';
  started_at: string | null;
  updated_at: string;
}

// Curriculum structure for creating tutorials
export interface CurriculumLesson {
  name: string;
  description?: string;
  concepts: { name: string; description?: string }[];
}

export interface CurriculumChapter {
  name: string;
  description?: string;
  lessons: CurriculumLesson[];
}

export interface CurriculumPart {
  name: string;
  difficulty: 1 | 2 | 3;
  chapters: CurriculumChapter[];
}

export interface Curriculum {
  name: string;
  description?: string;
  type?: 'programming' | 'general';
  difficulty_level?: 'beginner' | 'intermediate' | 'advanced';
  preferences?: Partial<Preferences>;
  parts: CurriculumPart[];
}

// Helper to get the tutorial ID (there's only one per project database)
function getTutorialId(): number | null {
  const tutorial = db.prepare('SELECT id FROM tutorials LIMIT 1').get() as { id: number } | undefined;
  return tutorial?.id ?? null;
}

// Boundary-work leaf facts: a chapter's interview / a part's capstone is "resolved" when a
// result row exists — the work was done, or (capstone only, since it's skippable) explicitly
// skipped. The gate/guard and routing key off "resolved". For a resolved capstone, the row's
// `completed` flag distinguishes done from skipped, used only for the ★/☆ display elsewhere.
function interviewResolved(chapterId: number): boolean {
  return !!db.prepare('SELECT 1 FROM interview_results WHERE chapter_id = ? LIMIT 1').get(chapterId);
}
function capstoneResolved(partId: number): boolean {
  return !!db.prepare('SELECT 1 FROM capstone_results WHERE part_id = ? LIMIT 1').get(partId);
}

// The chapter whose mock interview is due: the current lesson ends its chapter and is completed.
function interviewChapterId(position: ReturnType<typeof database.getCurrentPosition>): number {
  const lesson = position?.current_lesson;
  if (!position || !lesson) throw new Error('No current lesson, so no interview is due.');
  if (!position.is_chapter_end) {
    throw new Error("The current lesson doesn't end its chapter. The mock interview comes after the chapter's last lesson.");
  }
  if (!lesson.completed) {
    throw new Error("The chapter's last lesson isn't completed yet. The mock interview comes after it.");
  }
  return position.current_chapter!.id;
}

// The same, for the tools that change the interview: refused once it's resolved.
function openInterviewChapterId(position: ReturnType<typeof database.getCurrentPosition>): number {
  const chapterId = interviewChapterId(position);
  if (interviewResolved(chapterId)) {
    throw new Error("This chapter's interview is already resolved. A chapter holds one interview result.");
  }
  return chapterId;
}

function interviewState(chapterId: number): InterviewState {
  const row = db.prepare('SELECT plan, scores, best_score FROM interview_progress WHERE chapter_id = ?').get(chapterId) as
    { plan: string | null; scores: string; best_score: number | null } | undefined;
  const result = db.prepare('SELECT score, total FROM interview_results WHERE chapter_id = ? LIMIT 1').get(chapterId) as
    { score: number; total: number } | undefined;
  const plan = row?.plan ? JSON.parse(row.plan) as InterviewSlot[] : null;
  const scores = row ? JSON.parse(row.scores) as number[] : [];
  return {
    chapter_id: chapterId,
    resolved: !!result,
    plan,
    scores,
    answered: scores.length,
    finished: !!plan && scores.length === INTERVIEW_QUESTIONS,
    best_score: result ? result.score : row?.best_score ?? null,
    result: result ?? null,
  };
}
// A lesson holds one quiz result: a retake updates that row rather than adding one, so quiz
// averages and the score count each lesson once.
function quizResolved(lessonId: number): boolean {
  return !!db.prepare('SELECT 1 FROM quiz_results WHERE lesson_id = ? LIMIT 1').get(lessonId);
}

// The section a lesson is on: the pointer's section for the current lesson, null once a lesson
// is completed, and 'theory' for one not yet begun. Every reader of section state goes
// through here, so the pointer is the one place it's stored. With no lesson pointer set
// (before start_tutorial, or after reset_progress), the current lesson is the first one, as
// in getCurrentPosition.
function currentSection(lesson: { id: number; completed: number | boolean }): Section | null {
  if (lesson.completed) return null;
  const progress = db.prepare('SELECT current_lesson_id, current_section FROM progress LIMIT 1').get() as
    { current_lesson_id: number | null; current_section: Section } | undefined;
  if (!progress) return 'theory';
  const currentLessonId = progress.current_lesson_id ?? (db.prepare(`
    SELECT l.id FROM lessons l
    JOIN chapters c ON l.chapter_id = c.id
    JOIN parts p ON c.part_id = p.id
    ORDER BY p.sort_order, c.sort_order, l.sort_order
    LIMIT 1
  `).get() as { id: number } | undefined)?.id;
  return currentLessonId === lesson.id ? progress.current_section : 'theory';
}

// The final score, out of 2000: 576 for quiz answers (one point each), 480 for interviews (the
// raw score out of 40), 144 for clearing chapters (12 each), 600 for capstones (200 each,
// completed only), and 200 for the review queue, minus 4 for each item still left in it, never
// below 0. So a finished tutorial scores at least 144.
export const SCORE_MAX = 2000;
const POINTS_PER_CHAPTER_CLEARED = 12;
const POINTS_PER_CAPSTONE = 200;
const REVIEW_POINTS = 200;
const REVIEW_PENALTY_PER_ITEM = 4;

export type Rank = 'S+' | 'S' | 'A' | 'B' | 'C' | 'D' | 'E';
const RANK_THRESHOLDS: [Rank, number][] = [['S+', 2000], ['S', 1800], ['A', 1500], ['B', 1200], ['C', 900], ['D', 600]];

export interface Score {
  points: number;
  max: number;
  rank: Rank;
  breakdown: { quizzes: number; interviews: number; chapters: number; capstones: number; review: number };
}

function rankFor(points: number): Rank {
  return RANK_THRESHOLDS.find(([, min]) => points >= min)?.[0] ?? 'E';
}

function computeScore(tutorialId: number): Score {
  const quizzes = (db.prepare(`
    SELECT COALESCE(SUM(ROUND(qr.score * 12.0 / qr.total)), 0) as points FROM quiz_results qr
    JOIN lessons l ON qr.lesson_id = l.id JOIN chapters c ON l.chapter_id = c.id JOIN parts p ON c.part_id = p.id
    WHERE p.tutorial_id = ? AND qr.total > 0
  `).get(tutorialId) as { points: number }).points;
  const interviews = (db.prepare(`
    SELECT COALESCE(SUM(best), 0) as points FROM (
      SELECT MAX(ROUND(ir.score * 40.0 / ir.total)) as best FROM interview_results ir
      JOIN chapters c ON ir.chapter_id = c.id JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ? AND ir.total > 0 GROUP BY ir.chapter_id
    )
  `).get(tutorialId) as { points: number }).points;
  const chapterIds = db.prepare(`
    SELECT c.id FROM chapters c JOIN parts p ON c.part_id = p.id WHERE p.tutorial_id = ?
  `).all(tutorialId) as { id: number }[];
  const chapters = chapterIds.filter(c => isChapterComplete(c.id)).length * POINTS_PER_CHAPTER_CLEARED;
  const capstones = (db.prepare(`
    SELECT COUNT(DISTINCT cr.part_id) as n FROM capstone_results cr JOIN parts p ON cr.part_id = p.id
    WHERE p.tutorial_id = ? AND cr.completed = 1
  `).get(tutorialId) as { n: number }).n * POINTS_PER_CAPSTONE;
  const queued = (db.prepare('SELECT COUNT(*) as n FROM review_queue WHERE tutorial_id = ?').get(tutorialId) as { n: number }).n;
  const review = Math.max(0, REVIEW_POINTS - REVIEW_PENALTY_PER_ITEM * queued);

  const points = quizzes + interviews + chapters + capstones + review;
  return { points, max: SCORE_MAX, rank: rankFor(points), breakdown: { quizzes, interviews, chapters, capstones, review } };
}

// The score frozen when the tutorial was completed, or null before then. After completion the
// review queue keeps changing (post-game reviews, and a refill once it empties), so the score
// the learner earned is the one recorded at that moment.
function finalScore(tutorialId: number): Score | null {
  const row = db.prepare('SELECT final_score FROM tutorials WHERE id = ?').get(tutorialId) as { final_score: string | null } | undefined;
  return row?.final_score ? JSON.parse(row.final_score) as Score : null;
}

// A lesson's recorded quiz score, or null if it hasn't been taken.
function quizResult(lessonId: number): { score: number; total: number } | null {
  const row = db.prepare('SELECT score, total FROM quiz_results WHERE lesson_id = ? LIMIT 1').get(lessonId) as
    { score: number; total: number } | undefined;
  return row ? { score: row.score, total: row.total } : null;
}

// Structural boundary facts: is this the last lesson of its chapter / last chapter of its part.
function isLastLessonInChapter(chapterId: number, lessonSortOrder: number): boolean {
  const max = db.prepare('SELECT MAX(sort_order) as m FROM lessons WHERE chapter_id = ?').get(chapterId) as { m: number | null };
  return max.m !== null && lessonSortOrder === max.m;
}
function isLastChapterInPart(partId: number, chapterSortOrder: number): boolean {
  const max = db.prepare('SELECT MAX(sort_order) as m FROM chapters WHERE part_id = ?').get(partId) as { m: number | null };
  return max.m !== null && chapterSortOrder === max.m;
}

// Chapter/part completion is derived, never stored: a chapter or part is an
// aggregate of leaf facts (lesson completion + the interview/capstone logs), so
// computing it on read keeps a single source of truth and can't drift.

// A chapter is complete when all its lessons are complete AND its mock interview is done.
function isChapterComplete(chapterId: number): boolean {
  const lessons = db.prepare('SELECT completed FROM lessons WHERE chapter_id = ?').all(chapterId) as { completed: number }[];
  if (lessons.length === 0 || !lessons.every(l => !!l.completed)) return false;
  return interviewResolved(chapterId);
}

// A part is complete when all its chapters are complete (16 lessons + 4 interviews).
// The capstone is an optional, skippable bonus tracked separately as ★/☆ — it does NOT
// gate part completion (you can skip it, finish the tutorial, and still earn a certificate).
function isPartComplete(partId: number): boolean {
  const chapters = db.prepare('SELECT id FROM chapters WHERE part_id = ?').all(partId) as { id: number }[];
  return chapters.length > 0 && chapters.every(c => isChapterComplete(c.id));
}

// An archived run, summarized from its copy of the database.
export interface ArchivedRun {
  name: string;
  archived_on: string;
  status: 'not_started' | 'in_progress' | 'completed';
  lessons_cleared: number;
  total_lessons: number;
  position: { part: number; chapter: number; lesson: number } | null;
  rank: Rank | null;
}

// The project a run's files are in: the data directory's parent, as `multivac` sets it up.
// Anywhere else, the learner's files aren't known to be where archiving would move them from.
function projectDirForArchive(): string {
  if (basename(DATA_DIR!) !== '.multivac') {
    throw new Error(`The data directory isn't a project's .multivac folder, so there's no project to archive: ${DATA_DIR}`);
  }
  return dirname(DATA_DIR!);
}

// The files a run produces in the project: the learner's exercises and book, any completion
// certificate, and the capstone's test config.
function runFilesIn(projectDir: string): string[] {
  const certificates = readdirSync(projectDir).filter(entry => entry.endsWith('-certificate.txt'));
  return ['exercises', 'book', '.capstone', ...certificates].filter(entry => existsSync(join(projectDir, entry)));
}

// Put the run in progress into archive/{date}-{topic}/ in the project, laid out the way the
// project is: a copy of the database and of the .multivac files that describe the tutorial, then
// the run's files, moved. A second archive on the same day gets a numbered suffix.
function archiveCurrentRun(projectDir: string): { archive: string; moved: string[] } {
  const tutorial = db.prepare('SELECT name FROM tutorials WHERE id = ?').get(getTutorialId()) as { name: string };
  const topic = tutorial.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tutorial';
  // The learner's own date, not UTC's, which can already be tomorrow.
  const now = new Date();
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const stem = `${date}-${topic}`;
  let name = stem;
  for (let n = 2; existsSync(join(projectDir, 'archive', name)); n++) name = `${stem}-${n}`;
  const archiveDir = join(projectDir, 'archive', name);

  mkdirSync(join(archiveDir, '.multivac'), { recursive: true });
  db.saveCopy(join(archiveDir, '.multivac', 'learning.db'));
  for (const file of ['curriculum.md', 'current-info.md']) {
    if (existsSync(join(DATA_DIR!, file))) copyFileSync(join(DATA_DIR!, file), join(archiveDir, '.multivac', file));
  }
  const moved = runFilesIn(projectDir);
  for (const entry of moved) renameSync(join(projectDir, entry), join(archiveDir, entry));
  return { archive: `archive/${name}`, moved };
}

// Where a run stands, read from its database.
function summarizeRun(conn: SqliteAdapter): Omit<ArchivedRun, 'name' | 'archived_on'> {
  const tutorial = conn.prepare('SELECT id, final_score FROM tutorials LIMIT 1').get() as { id: number; final_score: string | null } | undefined;
  if (!tutorial) throw new Error('The archived run has no tutorial in its database.');
  const progress = conn.prepare('SELECT current_lesson_id, status FROM progress WHERE tutorial_id = ?').get(tutorial.id) as
    { current_lesson_id: number | null; status: ArchivedRun['status'] } | undefined;
  const counts = conn.prepare(`
    SELECT COUNT(*) AS total, SUM(l.completed) AS cleared FROM lessons l
    JOIN chapters c ON l.chapter_id = c.id JOIN parts p ON c.part_id = p.id WHERE p.tutorial_id = ?
  `).get(tutorial.id) as { total: number; cleared: number | null };
  const status = progress?.status ?? 'not_started';
  const position = status === 'completed' || !progress?.current_lesson_id ? null : (conn.prepare(`
    SELECT p.sort_order AS part, c.sort_order AS chapter, l.sort_order AS lesson FROM lessons l
    JOIN chapters c ON l.chapter_id = c.id JOIN parts p ON c.part_id = p.id WHERE l.id = ?
  `).get(progress.current_lesson_id) as { part: number; chapter: number; lesson: number } | undefined) ?? null;
  const rank = status === 'completed' && tutorial.final_score ? (JSON.parse(tutorial.final_score) as Score).rank : null;
  return { status, lessons_cleared: counts.cleared ?? 0, total_lessons: counts.total, position, rank };
}

// Database operations
export const database = {
  // Tutorial operations
  createTutorial(curriculum: Curriculum): Tutorial {
    // One tutorial per database: getTutorialId() takes the first row it finds, so a
    // second tutorial would be invisible while progress kept landing on the first.
    // Refuse rather than replace — the caller may have lost track of existing work.
    const existing = db.prepare('SELECT name FROM tutorials LIMIT 1').get() as { name: string } | undefined;
    if (existing) {
      throw new Error(
        `This project already has a tutorial ("${existing.name}"). A project holds one tutorial: ` +
        `resume it, or delete .multivac/learning.db to start a different topic.`
      );
    }

    const insertTutorial = db.prepare(
      'INSERT INTO tutorials (name, description, type, difficulty_level, preferences) VALUES (?, ?, ?, ?, ?)'
    );
    const insertPart = db.prepare(
      'INSERT INTO parts (tutorial_id, name, difficulty, sort_order) VALUES (?, ?, ?, ?)'
    );
    const insertChapter = db.prepare(
      'INSERT INTO chapters (part_id, name, description, sort_order) VALUES (?, ?, ?, ?)'
    );
    const insertLesson = db.prepare(
      'INSERT INTO lessons (chapter_id, name, description, sort_order) VALUES (?, ?, ?, ?)'
    );
    const insertConcept = db.prepare(
      'INSERT INTO concepts (lesson_id, name, description) VALUES (?, ?, ?)'
    );
    const insertProgress = db.prepare(
      'INSERT INTO progress (tutorial_id, status) VALUES (?, ?)'
    );

    const transaction = db.transaction(() => {
      const prefs = { ...DEFAULT_PREFERENCES, ...curriculum.preferences };
      const tutorialResult = insertTutorial.run(
        curriculum.name,
        curriculum.description || null,
        curriculum.type || 'general',
        curriculum.difficulty_level || 'beginner',
        JSON.stringify(prefs)
      );
      const tutorialId = tutorialResult.lastInsertRowid as number;

      for (let pi = 0; pi < curriculum.parts.length; pi++) {
        const part = curriculum.parts[pi];
        const partResult = insertPart.run(tutorialId, part.name, part.difficulty, pi + 1);
        const partId = partResult.lastInsertRowid as number;

        for (let ci = 0; ci < part.chapters.length; ci++) {
          const chapter = part.chapters[ci];
          const chapterResult = insertChapter.run(partId, chapter.name, chapter.description || null, ci + 1);
          const chapterId = chapterResult.lastInsertRowid as number;

          for (let lsi = 0; lsi < chapter.lessons.length; lsi++) {
            const lesson = chapter.lessons[lsi];
            const lessonResult = insertLesson.run(chapterId, lesson.name, lesson.description || null, lsi + 1);
            const lessonId = lessonResult.lastInsertRowid as number;

            for (const concept of lesson.concepts) {
              insertConcept.run(lessonId, concept.name, concept.description || null);
            }
          }
        }
      }

      insertProgress.run(tutorialId, 'not_started');

      const row = db.prepare('SELECT * FROM tutorials WHERE id = ?').get(tutorialId) as any;
      return { ...row, preferences: parsePreferences(row.preferences) } as Tutorial;
    });

    const tutorial = transaction();

    try {
      const tree = this.getCurriculumTree();
      if (tree) {
        writeFileSync(join(DATA_DIR, 'curriculum.md'), tree);
      }
    } catch (err) {
      console.error('Failed to write curriculum.md:', err);
    }

    return tutorial;
  },

  getTutorial(): {
    tutorial: Tutorial;
    parts: (Part & {
      chapters: (Chapter & {
        lessons: (Lesson & {
          concepts: Concept[];
          quiz_result: QuizResult | null;
        })[];
        interview_result: InterviewResult | null;
      })[];
      capstone_result: CapstoneResult | null;
    })[];
    progress: Progress | null;
    stats: {
      total_lessons: number;
      completed_lessons: number;
      total_concepts: number;
      average_quiz_score: number | null;
      total_interviews: number;
      completed_interviews: number;
      average_interview_score: number | null;
    };
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const tutorialRow = db.prepare('SELECT * FROM tutorials WHERE id = ?').get(tutorialId) as any;
    const tutorial = { ...tutorialRow, preferences: parsePreferences(tutorialRow.preferences) } as Tutorial;
    const parts = db.prepare('SELECT * FROM parts WHERE tutorial_id = ? ORDER BY sort_order').all(tutorialId) as Part[];

    const result = {
      tutorial,
      parts: parts.map(part => {
        const chapters = db.prepare('SELECT * FROM chapters WHERE part_id = ? ORDER BY sort_order').all(part.id) as Chapter[];
        const capstoneResult = db.prepare('SELECT * FROM capstone_results WHERE part_id = ? ORDER BY completed_at DESC LIMIT 1').get(part.id) as CapstoneResult | undefined;

        return {
          ...part,
          completed: isPartComplete(part.id),
          chapters: chapters.map(chapter => {
            const lessons = db.prepare('SELECT * FROM lessons WHERE chapter_id = ? ORDER BY sort_order').all(chapter.id) as Lesson[];
            const interviewResult = db.prepare('SELECT * FROM interview_results WHERE chapter_id = ? ORDER BY completed_at DESC LIMIT 1').get(chapter.id) as InterviewResult | undefined;

            return {
              ...chapter,
              completed: isChapterComplete(chapter.id),
              lessons: lessons.map(lesson => {
                const concepts = db.prepare('SELECT * FROM concepts WHERE lesson_id = ?').all(lesson.id) as Concept[];
                const quizResult = db.prepare('SELECT * FROM quiz_results WHERE lesson_id = ? ORDER BY completed_at DESC LIMIT 1').get(lesson.id) as QuizResult | undefined;

                return {
                  ...lesson,
                  completed: !!lesson.completed,
                  concepts,
                  quiz_result: quizResult || null
                };
              }),
              interview_result: interviewResult || null
            };
          }),
          capstone_result: capstoneResult || null
        };
      }),
      progress: db.prepare('SELECT * FROM progress WHERE tutorial_id = ?').get(tutorialId) as Progress | null,
      stats: this.getTutorialStats(tutorialId)
    };

    return result;
  },

  getTutorialStats(tutorialId: number): {
    total_lessons: number;
    completed_lessons: number;
    total_concepts: number;
    average_quiz_score: number | null;
    total_interviews: number;
    completed_interviews: number;
    average_interview_score: number | null;
  } {
    const lessonStats = db.prepare(`
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN l.completed = 1 THEN 1 ELSE 0 END) as completed
      FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number; completed: number };

    const conceptStats = db.prepare(`
      SELECT COUNT(*) as total
      FROM concepts co
      JOIN lessons l ON co.lesson_id = l.id
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number };

    const quizAvg = db.prepare(`
      SELECT AVG(CAST(qr.score AS FLOAT) / qr.total * 100) as avg_score
      FROM quiz_results qr
      JOIN lessons l ON qr.lesson_id = l.id
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { avg_score: number | null };

    const interviewStats = db.prepare(`
      SELECT
        COUNT(DISTINCT c.id) as total,
        COUNT(DISTINCT ir.chapter_id) as completed,
        AVG(CAST(ir.score AS FLOAT) / ir.total * 100) as avg_score
      FROM chapters c
      JOIN parts p ON c.part_id = p.id
      LEFT JOIN interview_results ir ON c.id = ir.chapter_id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number; completed: number; avg_score: number | null };

    return {
      total_lessons: lessonStats.total,
      completed_lessons: lessonStats.completed,
      total_concepts: conceptStats.total,
      average_quiz_score: quizAvg.avg_score !== null ? Math.round(quizAvg.avg_score * 10) / 10 : null,
      total_interviews: interviewStats.total,
      completed_interviews: interviewStats.completed,
      average_interview_score: interviewStats.avg_score !== null ? Math.round(interviewStats.avg_score * 10) / 10 : null
    };
  },

  getTutorialMetadata(): {
    name: string;
    type: 'programming' | 'general';
    status: 'not_started' | 'in_progress' | 'completed';
    difficulty_level: 'beginner' | 'intermediate' | 'advanced';
    created_at: string;
    completed_at: string | null;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const tutorial = db.prepare('SELECT * FROM tutorials WHERE id = ?').get(tutorialId) as Tutorial;
    const progress = db.prepare('SELECT * FROM progress WHERE tutorial_id = ?').get(tutorialId) as Progress | undefined;

    return {
      name: tutorial.name,
      type: tutorial.type,
      status: progress?.status || 'not_started',
      difficulty_level: tutorial.difficulty_level,
      created_at: tutorial.created_at,
      completed_at: tutorial.completed_at
    };
  },

  getPreferences(): Preferences | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const row = db.prepare('SELECT preferences FROM tutorials WHERE id = ?').get(tutorialId) as { preferences: string } | undefined;
    return parsePreferences(row?.preferences ?? null);
  },

  updatePreferences(updates: Partial<Preferences>): Preferences | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const row = db.prepare('SELECT preferences FROM tutorials WHERE id = ?').get(tutorialId) as { preferences: string } | undefined;
    const current = parsePreferences(row?.preferences ?? null);
    const merged = { ...current, ...updates };

    db.prepare('UPDATE tutorials SET preferences = ? WHERE id = ?').run(JSON.stringify(merged), tutorialId);
    return merged;
  },

  getPart(partId: number): {
    part: Part;
    chapters: (Chapter & {
      lessons: (Lesson & { concepts: Concept[] })[];
    })[];
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const part = db.prepare(
      'SELECT * FROM parts WHERE id = ? AND tutorial_id = ?'
    ).get(partId, tutorialId) as Part | undefined;

    if (!part) return null;

    const chapters = db.prepare(
      'SELECT * FROM chapters WHERE part_id = ? ORDER BY sort_order'
    ).all(partId) as Chapter[];

    const chaptersWithLessons = chapters.map(chapter => {
      const lessons = db.prepare(
        'SELECT * FROM lessons WHERE chapter_id = ? ORDER BY sort_order'
      ).all(chapter.id) as Lesson[];

      return {
        ...chapter,
        completed: isChapterComplete(chapter.id),
        lessons: lessons.map(lesson => {
          const concepts = db.prepare(
            'SELECT * FROM concepts WHERE lesson_id = ?'
          ).all(lesson.id) as Concept[];
          return {
            ...lesson,
            completed: !!lesson.completed,
            concepts,
          };
        }),
      };
    });

    return {
      part: { ...part, completed: isPartComplete(part.id) },
      chapters: chaptersWithLessons,
    };
  },

  getCurriculumTree(): string | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const tutorial = db.prepare('SELECT name FROM tutorials WHERE id = ?')
      .get(tutorialId) as { name: string } | undefined;
    if (!tutorial) return null;

    const progress = db.prepare('SELECT current_lesson_id FROM progress WHERE tutorial_id = ?')
      .get(tutorialId) as { current_lesson_id: number | null } | undefined;
    const currentLessonId = progress?.current_lesson_id ?? null;

    const parts = db.prepare(
      'SELECT * FROM parts WHERE tutorial_id = ? ORDER BY sort_order'
    ).all(tutorialId) as Part[];

    const treeParts: CurriculumTreePart[] = parts.map(part => {
      const chapters = db.prepare(
        'SELECT * FROM chapters WHERE part_id = ? ORDER BY sort_order'
      ).all(part.id) as Chapter[];
      const capstoneResult = db.prepare(
        'SELECT * FROM capstone_results WHERE part_id = ? ORDER BY completed_at DESC LIMIT 1'
      ).get(part.id) as CapstoneResult | undefined;

      const treeChapters: CurriculumTreeChapter[] = chapters.map(chapter => {
        const lessons = db.prepare(
          'SELECT * FROM lessons WHERE chapter_id = ? ORDER BY sort_order'
        ).all(chapter.id) as Lesson[];
        const interviewResult = db.prepare(
          'SELECT * FROM interview_results WHERE chapter_id = ? ORDER BY completed_at DESC LIMIT 1'
        ).get(chapter.id) as InterviewResult | undefined;

        return {
          sort_order: chapter.sort_order,
          name: chapter.name,
          lessons: lessons.map(l => ({
            id: l.id,
            sort_order: l.sort_order,
            name: l.name,
            completed: !!l.completed,
          })),
          has_interview: !!interviewResult,
        };
      });

      return {
        name: part.name,
        chapters: treeChapters,
        capstone: !capstoneResult ? 'upcoming' : capstoneResult.completed ? 'completed' : 'skipped',
      };
    });

    return formatCurriculumTree(tutorial.name, treeParts, currentLessonId);
  },

  getStats(): {
    tutorial: {
      total_lessons: number;
      completed_lessons: number;
      total_concepts: number;
      average_quiz_score: number | null;
      total_interviews: number;
      completed_interviews: number;
      average_interview_score: number | null;
      capstones_completed: number;
      total_capstones: number;
    };
    score: Score;
    parts: Array<{
      part_id: number;
      name: string;
      sort_order: number;
      completed: boolean;
      total_lessons: number;
      completed_lessons: number;
      average_quiz_score: number | null;
      total_interviews: number;
      completed_interviews: number;
      average_interview_score: number | null;
      capstone_completed: boolean;
    }>;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const lessonStats = db.prepare(`
      SELECT COUNT(*) as total,
        SUM(CASE WHEN l.completed = 1 THEN 1 ELSE 0 END) as completed
      FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number; completed: number };

    const conceptStats = db.prepare(`
      SELECT COUNT(*) as total
      FROM concepts co
      JOIN lessons l ON co.lesson_id = l.id
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number };

    const quizAvg = db.prepare(`
      SELECT AVG(CAST(qr.score AS FLOAT) / qr.total * 100) as avg_score
      FROM quiz_results qr
      JOIN lessons l ON qr.lesson_id = l.id
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { avg_score: number | null };

    const interviewStats = db.prepare(`
      SELECT COUNT(DISTINCT c.id) as total,
        COUNT(DISTINCT ir.chapter_id) as completed,
        AVG(CAST(ir.score AS FLOAT) / ir.total * 100) as avg_score
      FROM chapters c
      JOIN parts p ON c.part_id = p.id
      LEFT JOIN interview_results ir ON c.id = ir.chapter_id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number; completed: number; avg_score: number | null };

    const capstoneStats = db.prepare(`
      SELECT COUNT(DISTINCT p.id) as total,
        SUM(CASE WHEN cr.completed = 1 THEN 1 ELSE 0 END) as completed
      FROM parts p
      LEFT JOIN capstone_results cr ON cr.part_id = p.id
      WHERE p.tutorial_id = ?
    `).get(tutorialId) as { total: number; completed: number | null };

    const parts = db.prepare(
      'SELECT * FROM parts WHERE tutorial_id = ? ORDER BY sort_order'
    ).all(tutorialId) as Part[];

    const partStats = parts.map(part => {
      const lessons = db.prepare(`
        SELECT COUNT(*) as total,
          SUM(CASE WHEN l.completed = 1 THEN 1 ELSE 0 END) as completed
        FROM lessons l
        JOIN chapters c ON l.chapter_id = c.id
        WHERE c.part_id = ?
      `).get(part.id) as { total: number; completed: number };

      const partQuiz = db.prepare(`
        SELECT AVG(CAST(qr.score AS FLOAT) / qr.total * 100) as avg_score
        FROM quiz_results qr
        JOIN lessons l ON qr.lesson_id = l.id
        JOIN chapters c ON l.chapter_id = c.id
        WHERE c.part_id = ?
      `).get(part.id) as { avg_score: number | null };

      const partInterviews = db.prepare(`
        SELECT COUNT(DISTINCT c.id) as total,
          COUNT(DISTINCT ir.chapter_id) as completed,
          AVG(CAST(ir.score AS FLOAT) / ir.total * 100) as avg_score
        FROM chapters c
        LEFT JOIN interview_results ir ON c.id = ir.chapter_id
        WHERE c.part_id = ?
      `).get(part.id) as { total: number; completed: number; avg_score: number | null };

      const partCapstone = db.prepare(
        'SELECT * FROM capstone_results WHERE part_id = ? ORDER BY completed_at DESC LIMIT 1'
      ).get(part.id) as CapstoneResult | undefined;

      return {
        part_id: part.id,
        name: part.name,
        sort_order: part.sort_order,
        completed: isPartComplete(part.id),
        total_lessons: lessons.total,
        completed_lessons: lessons.completed,
        average_quiz_score: partQuiz.avg_score !== null ? Math.round(partQuiz.avg_score * 10) / 10 : null,
        total_interviews: partInterviews.total,
        completed_interviews: partInterviews.completed,
        average_interview_score: partInterviews.avg_score !== null ? Math.round(partInterviews.avg_score * 10) / 10 : null,
        capstone_completed: partCapstone ? !!partCapstone.completed : false,
      };
    });

    return {
      tutorial: {
        total_lessons: lessonStats.total,
        completed_lessons: lessonStats.completed,
        total_concepts: conceptStats.total,
        average_quiz_score: quizAvg.avg_score !== null ? Math.round(quizAvg.avg_score * 10) / 10 : null,
        total_interviews: interviewStats.total,
        completed_interviews: interviewStats.completed,
        average_interview_score: interviewStats.avg_score !== null ? Math.round(interviewStats.avg_score * 10) / 10 : null,
        capstones_completed: capstoneStats.completed ?? 0,
        total_capstones: capstoneStats.total,
      },
      score: finalScore(tutorialId) ?? computeScore(tutorialId),
      parts: partStats,
    };
  },

  getChapter(chapterId: number): {
    chapter: Chapter;
    lessons: (Lesson & { concepts: Concept[] })[];
    average_quiz_score: number | null;
    interview: { score: number; total: number } | null;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const chapter = db.prepare(`
      SELECT c.* FROM chapters c
      JOIN parts p ON c.part_id = p.id
      WHERE c.id = ? AND p.tutorial_id = ?
    `).get(chapterId, tutorialId) as Chapter | undefined;

    if (!chapter) return null;

    const lessons = db.prepare(
      'SELECT * FROM lessons WHERE chapter_id = ? ORDER BY sort_order'
    ).all(chapterId) as Lesson[];

    // Chapter-level results, computed on read the way getStats does per part.
    const quiz = db.prepare(`
      SELECT AVG(CAST(qr.score AS FLOAT) / qr.total * 100) as avg_score
      FROM quiz_results qr
      JOIN lessons l ON qr.lesson_id = l.id
      WHERE l.chapter_id = ?
    `).get(chapterId) as { avg_score: number | null };

    const interview = db.prepare(
      'SELECT score, total FROM interview_results WHERE chapter_id = ? ORDER BY completed_at DESC LIMIT 1'
    ).get(chapterId) as { score: number; total: number } | undefined;

    return {
      chapter: { ...chapter, completed: isChapterComplete(chapter.id) },
      lessons: lessons.map(lesson => {
        const concepts = db.prepare(
          'SELECT * FROM concepts WHERE lesson_id = ?'
        ).all(lesson.id) as Concept[];
        return { ...lesson, completed: !!lesson.completed, concepts };
      }),
      // Checked against null, not falsiness, so a genuine 0% still reads as 0.
      average_quiz_score: quiz.avg_score !== null ? Math.round(quiz.avg_score * 10) / 10 : null,
      interview: interview ? { score: interview.score, total: interview.total } : null,
    };
  },

  getChapterProgress(chapterId: number): string | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const chapter = db.prepare(`
      SELECT c.id, c.name, c.sort_order, p.sort_order as part_sort_order FROM chapters c
      JOIN parts p ON c.part_id = p.id
      WHERE c.id = ? AND p.tutorial_id = ?
    `).get(chapterId, tutorialId) as { id: number; name: string; sort_order: number; part_sort_order: number } | undefined;

    if (!chapter) return null;

    const lessons = db.prepare(
      'SELECT id, sort_order, name, completed FROM lessons WHERE chapter_id = ? ORDER BY sort_order'
    ).all(chapterId) as { id: number; sort_order: number; name: string; completed: number }[];

    return formatChapterProgress({
      part_sort_order: chapter.part_sort_order,
      chapter_sort_order: chapter.sort_order,
      chapter_name: chapter.name,
      lessons: lessons.map(l => ({ ...l, completed: !!l.completed, current_section: currentSection(l) })),
      interview_resolved: interviewResolved(chapter.id),
    });
  },

  getLesson(lessonId: number): {
    lesson: Lesson & { concepts: Concept[]; current_section: Section | null; quiz: { score: number; total: number } | null };
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const lesson = db.prepare(`
      SELECT l.* FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE l.id = ? AND p.tutorial_id = ?
    `).get(lessonId, tutorialId) as Lesson | undefined;

    if (!lesson) return null;

    const concepts = db.prepare(
      'SELECT * FROM concepts WHERE lesson_id = ?'
    ).all(lessonId) as Concept[];

    return {
      lesson: { ...lesson, completed: !!lesson.completed, current_section: currentSection(lesson), quiz: quizResult(lessonId), concepts },
    };
  },

  getCurrentPosition(): {
    tutorial_name: string;
    type: 'programming' | 'general';
    difficulty_level: 'beginner' | 'intermediate' | 'advanced';
    current_lesson: Lesson | null;
    current_section: Section | null;
    current_chapter: Chapter | null;
    current_part: Part | null;
    position: { part: number; chapter: number; lesson: number } | null;
    is_chapter_start: boolean;
    is_chapter_end: boolean;
    is_part_end: boolean;
    interview_resolved: boolean;
    capstone_resolved: boolean;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const tutorial = db.prepare('SELECT * FROM tutorials WHERE id = ?').get(tutorialId) as Tutorial;

    const progress = db.prepare('SELECT * FROM progress WHERE tutorial_id = ?').get(tutorialId) as Progress | undefined;

    if (!progress || !progress.current_lesson_id) {
      // Find first lesson
      const firstLesson = db.prepare(`
        SELECT l.*, c.part_id, c.sort_order as chapter_order, p.sort_order as part_order
        FROM lessons l
        JOIN chapters c ON l.chapter_id = c.id
        JOIN parts p ON c.part_id = p.id
        WHERE p.tutorial_id = ?
        ORDER BY p.sort_order, c.sort_order, l.sort_order
        LIMIT 1
      `).get(tutorialId) as (Lesson & { part_id: number; chapter_order: number; part_order: number }) | undefined;

      if (!firstLesson) return { tutorial_name: tutorial.name, type: tutorial.type, difficulty_level: tutorial.difficulty_level, current_lesson: null, current_section: null, current_chapter: null, current_part: null, position: null, is_chapter_start: false, is_chapter_end: false, is_part_end: false, interview_resolved: false, capstone_resolved: false };

      const chapter = db.prepare('SELECT * FROM chapters WHERE id = ?').get(firstLesson.chapter_id) as Chapter;
      const part = db.prepare('SELECT * FROM parts WHERE id = ?').get(firstLesson.part_id) as Part;

      const isChapterEnd = isLastLessonInChapter(firstLesson.chapter_id, firstLesson.sort_order);
      return {
        tutorial_name: tutorial.name,
        type: tutorial.type,
        difficulty_level: tutorial.difficulty_level,
        current_lesson: firstLesson,
        current_section: currentSection(firstLesson),
        current_chapter: chapter,
        current_part: part,
        position: { part: firstLesson.part_order, chapter: firstLesson.chapter_order, lesson: firstLesson.sort_order },
        is_chapter_start: firstLesson.sort_order === 1,
        is_chapter_end: isChapterEnd,
        is_part_end: isChapterEnd && isLastChapterInPart(part.id, chapter.sort_order),
        interview_resolved: interviewResolved(chapter.id),
        capstone_resolved: capstoneResolved(part.id)
      };
    }

    const lesson = db.prepare('SELECT * FROM lessons WHERE id = ?').get(progress.current_lesson_id) as Lesson | undefined;
    if (!lesson) return { tutorial_name: tutorial.name, type: tutorial.type, difficulty_level: tutorial.difficulty_level, current_lesson: null, current_section: null, current_chapter: null, current_part: null, position: null, is_chapter_start: false, is_chapter_end: false, is_part_end: false, interview_resolved: false, capstone_resolved: false };

    const chapter = db.prepare('SELECT * FROM chapters WHERE id = ?').get(lesson.chapter_id) as Chapter;
    const part = db.prepare('SELECT * FROM parts WHERE id = ?').get(chapter.part_id) as Part;

    const isChapterEnd = isLastLessonInChapter(lesson.chapter_id, lesson.sort_order);
    return {
      tutorial_name: tutorial.name,
      type: tutorial.type,
      difficulty_level: tutorial.difficulty_level,
      current_lesson: lesson,
      current_section: currentSection(lesson),
      current_chapter: chapter,
      current_part: part,
      position: { part: part.sort_order, chapter: chapter.sort_order, lesson: lesson.sort_order },
      is_chapter_start: lesson.sort_order === 1,
      is_chapter_end: isChapterEnd,
      is_part_end: isChapterEnd && isLastChapterInPart(part.id, chapter.sort_order),
      interview_resolved: interviewResolved(chapter.id),
      capstone_resolved: capstoneResolved(part.id)
    };
  },

  // Mark the current lesson's content as complete and queue it for review. This is what
  // finishes the Socratic review, the lesson's last section, so it's refused until the
  // section pointer reaches it.
  // Does NOT move the lesson pointer: boundary work (interview/capstone) and the
  // pointer advance are separate, controller-driven steps, so the pointer stays
  // on this lesson until that work is logged.
  completeLesson(): { completed: boolean; reason?: string; lesson: Lesson | null } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const currentPos = this.getCurrentPosition();
    if (!currentPos || !currentPos.current_lesson) {
      return { completed: false, reason: 'no current lesson', lesson: null };
    }

    const lesson = currentPos.current_lesson;
    const section = currentPos.current_section;
    // Completing a lesson again would put it back in the review queue after it was reviewed.
    if (section === null) {
      return { completed: false, reason: 'the lesson is already completed', lesson };
    }
    if (section !== 'socratic') {
      return { completed: false, reason: `the lesson is on its ${section} section — the Socratic review comes last`, lesson };
    }
    db.prepare('UPDATE lessons SET completed = 1 WHERE id = ?').run(lesson.id);
    this.addToReviewQueue(tutorialId, lesson.id);

    return { completed: true, lesson };
  },

  // Move the section pointer to the current lesson's next section. Each move follows the
  // learner's choice to go on, including leaving the quiz once its result is recorded.
  //
  // Guard: refuses to leave the quiz until its result is recorded, and to move past the
  // Socratic review, which complete_lesson finishes. `advanced: false` signals the no-op.
  advanceSection(): { advanced: boolean; reason?: string; current_section: Section | null } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const currentPos = this.getCurrentPosition();
    if (!currentPos || !currentPos.current_lesson) {
      return { advanced: false, reason: 'no current lesson', current_section: null };
    }
    const section = currentPos.current_section;
    const refuse = (reason: string) => ({ advanced: false as const, reason, current_section: section });

    if (section === null) {
      return refuse('the lesson is already completed — call advance_position to move to the next one');
    }
    if (section === 'socratic') {
      return refuse('the Socratic review is the last section — call complete_lesson to finish the lesson');
    }
    if (section === 'quiz' && !quizResolved(currentPos.current_lesson.id)) {
      return refuse('the quiz is not recorded — call log_quiz_result');
    }

    const next = SECTIONS[SECTIONS.indexOf(section) + 1];
    db.prepare(`UPDATE progress SET current_section = ?, updated_at = datetime('now') WHERE tutorial_id = ?`)
      .run(next, tutorialId);
    return { advanced: true, current_section: next };
  },

  // Move the pointer to the next lesson, or mark the tutorial completed when
  // there is no next lesson. Marks nothing else complete — lesson completion is
  // recorded by completeLesson, chapter/part completion is derived from the logs.
  //
  // Guard: refuses to advance off a position with unfinished work — an incomplete
  // lesson, an unresolved chapter interview (at a chapter end), or an unresolved
  // part capstone (at a part end). None of these has a legitimate advance-past in
  // the flow, and advancing would strand the work behind the forward-only pointer:
  // a permanent "hole" (skipped lesson/interview never re-offered, or a never-run
  // capstone). `advanced: false` signals the no-op. ("Resolved" allows a skipped
  // capstone through — skip records a result row, so the gate is satisfied.) It also refuses
  // once the tutorial is complete: the pointer stays on the last lesson, where every other
  // check passes, so without this a repeat call would complete the tutorial again.
  advancePosition(): {
    advanced: boolean;
    reason?: string;
    previous_lesson: Lesson | null;
    new_lesson: Lesson | null;
    tutorial_completed: boolean;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const currentPos = this.getCurrentPosition();
    if (!currentPos || !currentPos.current_lesson) {
      return { advanced: false, reason: 'no current lesson', previous_lesson: null, new_lesson: null, tutorial_completed: false };
    }

    const previousLesson = currentPos.current_lesson;

    const refuse = (reason: string) => ({
      advanced: false as const,
      reason,
      previous_lesson: previousLesson,
      new_lesson: null,
      tutorial_completed: false
    });

    const status = (db.prepare('SELECT status FROM progress WHERE tutorial_id = ?').get(tutorialId) as { status: string } | undefined)?.status;
    if (status === 'completed') {
      return { ...refuse('the tutorial is already complete — there is nothing left to advance to'), tutorial_completed: true };
    }
    if (!previousLesson.completed) {
      return refuse('current lesson is not completed — call complete_lesson before advancing');
    }
    if (currentPos.is_chapter_end && !currentPos.interview_resolved) {
      return refuse('chapter interview not resolved — run the mock interview before advancing');
    }
    if (currentPos.is_part_end && !currentPos.capstone_resolved) {
      return refuse('part capstone not resolved — run or skip the capstone before advancing');
    }

    // Find the next lesson in curriculum order.
    const nextLesson = db.prepare(`
      SELECT l.*, c.part_id, c.sort_order as chapter_order, p.sort_order as part_order
      FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
        AND (
          (p.sort_order = ? AND c.sort_order = ? AND l.sort_order > ?)
          OR (p.sort_order = ? AND c.sort_order > ?)
          OR (p.sort_order > ?)
        )
      ORDER BY p.sort_order, c.sort_order, l.sort_order
      LIMIT 1
    `).get(
      tutorialId,
      currentPos.position!.part, currentPos.position!.chapter, currentPos.position!.lesson,
      currentPos.position!.part, currentPos.position!.chapter,
      currentPos.position!.part
    ) as (Lesson & { part_id: number; chapter_order: number; part_order: number }) | undefined;

    if (nextLesson) {
      db.prepare(`
        UPDATE progress SET current_lesson_id = ?, current_section = 'theory', status = 'in_progress', updated_at = datetime('now')
        WHERE tutorial_id = ?
      `).run(nextLesson.id, tutorialId);
    } else {
      db.prepare(`
        UPDATE progress SET status = 'completed', updated_at = datetime('now')
        WHERE tutorial_id = ?
      `).run(tutorialId);
      db.prepare(`
        UPDATE tutorials SET completed = 1, completed_at = datetime('now'), final_score = ?
        WHERE id = ?
      `).run(JSON.stringify(computeScore(tutorialId)), tutorialId);
    }

    return {
      advanced: true,
      previous_lesson: previousLesson,
      new_lesson: nextLesson || null,
      tutorial_completed: !nextLesson
    };
  },

  // Review queue operations
  // Queue the completed lesson's review items at the end, or move them there if already queued.
  addToReviewQueue(tutorialId: number, lessonId: number): void {
    const insert = db.prepare(`
      INSERT INTO review_queue (tutorial_id, lesson_id, concept_id, position, added_at)
      VALUES (?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM review_queue WHERE tutorial_id = ?), datetime('now'))
      ON CONFLICT(tutorial_id, concept_id) DO UPDATE SET
        position = excluded.position,
        added_at = excluded.added_at
    `);
    for (const conceptId of reviewItemsFor(lessonId)) insert.run(tutorialId, lessonId, conceptId, tutorialId);
  },

  // The concepts waiting for review, in queue order. With onePerLesson, a round takes each
  // lesson's first item until it has `limit` of them, so it spreads across lessons; without it,
  // items come in plain queue order.
  getReviewQueue(limit?: number, onePerLesson = false): {
    queue: {
      concept: Concept;
      lesson: { id: number; chapter_id: number; name: string; sort_order: number };
      queue_position: number;
    }[];
    total_in_queue: number;
    queue_replenished: boolean;
  } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    // A completed tutorial's queue refills once it's empty, for a fresh review cycle.
    let queueReplenished = false;
    const count = () => (db.prepare('SELECT COUNT(*) as count FROM review_queue WHERE tutorial_id = ?').get(tutorialId) as { count: number }).count;
    if (count() === 0) {
      const progress = db.prepare('SELECT status FROM progress WHERE tutorial_id = ?').get(tutorialId) as { status: string } | undefined;
      if (progress?.status === 'completed') {
        this.replenishReviewQueue(tutorialId);
        queueReplenished = true;
      }
    }

    const rows = db.prepare(`
      SELECT rq.position, rq.lesson_id, c.id as concept_id, c.name as concept_name, c.description as concept_description,
             l.chapter_id, l.name as lesson_name, l.sort_order as lesson_sort_order
      FROM review_queue rq
      JOIN concepts c ON rq.concept_id = c.id
      JOIN lessons l ON rq.lesson_id = l.id
      WHERE rq.tutorial_id = ?
      ORDER BY rq.position ASC
    `).all(tutorialId) as {
      position: number; lesson_id: number; concept_id: number; concept_name: string; concept_description: string | null;
      chapter_id: number; lesson_name: string; lesson_sort_order: number;
    }[];

    const seenLessons = new Set<number>();
    const picked = rows.filter(row => {
      if (!onePerLesson) return true;
      if (seenLessons.has(row.lesson_id)) return false;
      seenLessons.add(row.lesson_id);
      return true;
    }).slice(0, limit);

    return {
      queue: picked.map(row => ({
        concept: { id: row.concept_id, lesson_id: row.lesson_id, name: row.concept_name, description: row.concept_description } as Concept,
        lesson: { id: row.lesson_id, chapter_id: row.chapter_id, name: row.lesson_name, sort_order: row.lesson_sort_order },
        queue_position: row.position,
      })),
      total_in_queue: count(),
      queue_replenished: queueReplenished,
    };
  },

  // A fresh cycle: one concept from every lesson, picked at random, in curriculum order.
  replenishReviewQueue(tutorialId: number): void {
    const lessons = db.prepare(`
      SELECT l.id
      FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
      ORDER BY p.sort_order, c.sort_order, l.sort_order
    `).all(tutorialId) as { id: number }[];

    const insert = db.prepare(`
      INSERT INTO review_queue (tutorial_id, lesson_id, concept_id, position, added_at)
      VALUES (?, ?, ?, ?, datetime('now'))
    `);
    lessons.forEach((lesson, i) => {
      const conceptIds = (db.prepare('SELECT id FROM concepts WHERE lesson_id = ?').all(lesson.id) as { id: number }[]).map(c => c.id);
      if (conceptIds.length > 0) insert.run(tutorialId, lesson.id, conceptIds[Math.floor(Math.random() * conceptIds.length)], i + 1);
    });
  },

  logReviewResult(conceptId: number, correct: boolean): { removed: boolean; new_position: number | null } | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    if (correct) {
      // Remove from queue
      db.prepare('DELETE FROM review_queue WHERE tutorial_id = ? AND concept_id = ?').run(tutorialId, conceptId);
      return { removed: true, new_position: null };
    } else {
      // Move to end of queue
      const maxPos = db.prepare(
        'SELECT MAX(position) as max_pos FROM review_queue WHERE tutorial_id = ?'
      ).get(tutorialId) as { max_pos: number | null };

      const newPosition = (maxPos.max_pos ?? 0) + 1;

      db.prepare('UPDATE review_queue SET position = ? WHERE tutorial_id = ? AND concept_id = ?')
        .run(newPosition, tutorialId, conceptId);

      return { removed: false, new_position: newPosition };
    }
  },

  // Start the tutorial over, keeping a copy of the run so far in archive/ (see archiveCurrentRun).
  // Progress is reset last, so a failure partway leaves the run as it was.
  restartTutorial(): { archive: string; moved: string[] } | null {
    if (!getTutorialId()) return null;
    const result = archiveCurrentRun(projectDirForArchive());
    this.resetProgress();
    return result;
  },

  // The runs in the project's archive/ folder, newest first, each summarized from its copy of the
  // database: where it stood, how much of it was cleared, and, once completed, its rank.
  listArchives(): ArchivedRun[] {
    const archiveRoot = join(projectDirForArchive(), 'archive');
    if (!existsSync(archiveRoot)) return [];
    const names = readdirSync(archiveRoot)
      .filter(name => existsSync(join(archiveRoot, name, '.multivac', 'learning.db')))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    const runs: ArchivedRun[] = [];
    for (const name of names) {
      const archived = SqliteAdapter.openInMemory(join(archiveRoot, name, '.multivac', 'learning.db'));
      prepareSchema(archived);
      runs.push({ name, archived_on: name.slice(0, 10), ...summarizeRun(archived) });
    }
    return runs;
  },

  // Switch to an archived run. The run in progress is archived first, the way restarting archives
  // it, unless it's brand new (not started, with no files), which holds nothing to keep. Then the
  // chosen run's files move back into the project, its database replaces the current one, and its
  // emptied archive folder is removed. Its database is opened and migrated, and every file's place
  // in the project checked, before anything moves; a move that fails puts everything back.
  restoreArchive(name: string): { restored: ArchivedRun; archive: string | null } {
    const projectDir = projectDirForArchive();
    const archiveRoot = join(projectDir, 'archive');
    const chosenDir = join(archiveRoot, name);
    if (!name || name !== basename(name) || name.startsWith('.') || !existsSync(join(chosenDir, '.multivac', 'learning.db'))) {
      throw new Error(`There's no archived run named "${name}" in archive/.`);
    }
    const incoming = SqliteAdapter.openInMemory(join(chosenDir, '.multivac', 'learning.db'));
    prepareSchema(incoming);
    const restored = { name, archived_on: name.slice(0, 10), ...summarizeRun(incoming) };

    const tutorialId = getTutorialId();
    const status = tutorialId
      ? (db.prepare('SELECT status FROM progress WHERE tutorial_id = ?').get(tutorialId) as { status: string } | undefined)?.status
      : undefined;
    const brandNew = (!status || status === 'not_started') && runFilesIn(projectDir).length === 0;
    const archiving = Boolean(tutorialId) && !brandNew;

    // Every file coming back needs a free place in the project. The run in progress frees its own
    // files' places when it's archived; anything else already there stops the restore before it
    // starts.
    const entries = readdirSync(chosenDir).filter(entry => entry !== '.multivac');
    const freed = archiving ? runFilesIn(projectDir) : [];
    const taken = entries.filter(entry => existsSync(join(projectDir, entry)) && !freed.includes(entry));
    if (taken.length > 0) {
      throw new Error(`The project already has ${taken.join(', ')}, so the archived run's files can't move back. Nothing was restored.`);
    }

    const current = archiving ? archiveCurrentRun(projectDir) : null;
    const movedBack: string[] = [];
    try {
      for (const entry of entries) {
        renameSync(join(chosenDir, entry), join(projectDir, entry));
        movedBack.push(entry);
      }
    } catch (error) {
      // Put everything back where it was: the chosen run's files into its archive, and the run in
      // progress's files out of the archive just made for it.
      for (const entry of movedBack) renameSync(join(projectDir, entry), join(chosenDir, entry));
      if (current) {
        for (const entry of current.moved) renameSync(join(projectDir, current.archive, entry), join(projectDir, entry));
        rmSync(join(projectDir, current.archive), { recursive: true, force: true });
      }
      throw error;
    }
    const archive = current?.archive ?? null;

    for (const file of ['curriculum.md', 'current-info.md']) {
      if (existsSync(join(chosenDir, '.multivac', file))) copyFileSync(join(chosenDir, '.multivac', file), join(DATA_DIR!, file));
    }
    db.replaceWith(incoming);
    rmSync(chosenDir, { recursive: true, force: true });
    return { restored, archive };
  },

  // Reset all progress while keeping the curriculum structure
  resetProgress(): boolean {
    const tutorialId = getTutorialId();
    if (!tutorialId) return false;

    db.transaction(() => {
      // Reset progress table
      db.prepare(`
        UPDATE progress
        SET current_lesson_id = NULL, current_section = 'theory', status = 'not_started', started_at = NULL, updated_at = datetime('now')
        WHERE tutorial_id = ?
      `).run(tutorialId);

      // Clear tutorial completion
      db.prepare('UPDATE tutorials SET completed = 0, completed_at = NULL, final_score = NULL WHERE id = ?').run(tutorialId);

      // Clear part completion
      db.prepare('UPDATE parts SET completed = 0 WHERE tutorial_id = ?').run(tutorialId);

      // Clear chapter completion
      db.prepare(`
        UPDATE chapters SET completed = 0
        WHERE part_id IN (SELECT id FROM parts WHERE tutorial_id = ?)
      `).run(tutorialId);

      // Clear lesson completion
      db.prepare(`
        UPDATE lessons SET completed = 0
        WHERE chapter_id IN (
          SELECT c.id FROM chapters c
          JOIN parts p ON c.part_id = p.id
          WHERE p.tutorial_id = ?
        )
      `).run(tutorialId);

      // Clear review queue
      db.prepare('DELETE FROM review_queue WHERE tutorial_id = ?').run(tutorialId);

      // Clear quiz results
      db.prepare(`
        DELETE FROM quiz_results
        WHERE lesson_id IN (
          SELECT ls.id FROM lessons ls
          JOIN chapters c ON ls.chapter_id = c.id
          JOIN parts p ON c.part_id = p.id
          WHERE p.tutorial_id = ?
        )
      `).run(tutorialId);

      // Clear interview results
      db.prepare(`
        DELETE FROM interview_results
        WHERE chapter_id IN (
          SELECT c.id FROM chapters c
          JOIN parts p ON c.part_id = p.id
          WHERE p.tutorial_id = ?
        )
      `).run(tutorialId);

      // Clear interviews in progress
      db.prepare(`
        DELETE FROM interview_progress
        WHERE chapter_id IN (
          SELECT c.id FROM chapters c
          JOIN parts p ON c.part_id = p.id
          WHERE p.tutorial_id = ?
        )
      `).run(tutorialId);

      // Clear capstone results
      db.prepare(`
        DELETE FROM capstone_results
        WHERE part_id IN (SELECT id FROM parts WHERE tutorial_id = ?)
      `).run(tutorialId);
    })();

    return true;
  },

  // Record the current lesson's quiz. The pointer stays on the quiz until the learner chooses
  // to go on, so a recorded quiz with the pointer still on it is a normal state: the quiz is
  // done and the learner hasn't moved on yet. A result logged then is a retake: the lesson
  // keeps its better score, and every concept missed in any attempt stays marked for review.
  // Once the learner has moved on, the quiz is closed.
  logQuizResult(score: number, total: number, missedConceptIds: number[]): QuizResult & { retake: boolean } {
    const currentPos = this.getCurrentPosition();
    const lesson = currentPos?.current_lesson;
    if (!lesson) throw new Error('No current lesson to record a quiz for.');
    if (currentPos.current_section !== 'quiz') {
      throw new Error(quizResolved(lesson.id)
        ? `Lesson ${lesson.id} has moved on from its quiz. A retake is only possible before the learner continues.`
        : `The lesson is on its ${currentPos.current_section} section; the quiz comes after the exercise.`);
    }

    const existing = db.prepare('SELECT * FROM quiz_results WHERE lesson_id = ? LIMIT 1').get(lesson.id) as QuizResult | undefined;
    if (existing) {
      const missed = new Set<number>([...(existing.missed_concepts ? JSON.parse(existing.missed_concepts) : []), ...missedConceptIds]);
      const better = score / total > existing.score / existing.total;
      db.prepare('UPDATE quiz_results SET score = ?, total = ?, missed_concepts = ? WHERE id = ?').run(
        better ? score : existing.score, better ? total : existing.total, JSON.stringify([...missed]), existing.id,
      );
      return { ...(db.prepare('SELECT * FROM quiz_results WHERE id = ?').get(existing.id) as QuizResult), retake: true };
    }

    const result = db.prepare(`
      INSERT INTO quiz_results (lesson_id, score, total, missed_concepts)
      VALUES (?, ?, ?, ?)
    `).run(lesson.id, score, total, JSON.stringify(missedConceptIds));
    return { ...(db.prepare('SELECT * FROM quiz_results WHERE id = ?').get(result.lastInsertRowid) as QuizResult), retake: false };
  },

  // The current chapter's mock interview: its plan, the scores so far, and the best total of
  // any finished attempt. Available once the chapter's last lesson is completed.
  getInterview(): InterviewState {
    const chapterId = interviewChapterId(this.getCurrentPosition());
    return interviewState(chapterId);
  },

  // Store the plan for an interview attempt: 8 slots, written before any question is. Refused
  // while a plan is stored: an attempt in progress resumes from its plan, and a finished one
  // is cleared by retakeInterview first.
  planInterview(slots: InterviewSlot[]): InterviewState {
    const chapterId = openInterviewChapterId(this.getCurrentPosition());
    if (interviewState(chapterId).plan) {
      throw new Error('This interview already has a plan. Resume it from the next unanswered question, or, once it is finished, call retake_interview first.');
    }
    if (!Array.isArray(slots) || slots.length !== INTERVIEW_QUESTIONS) {
      throw new Error(`An interview plan has exactly ${INTERVIEW_QUESTIONS} slots.`);
    }
    for (const [i, slot] of slots.entries()) {
      const validConcepts = Array.isArray(slot?.concepts) && slot.concepts.length > 0
        && slot.concepts.every(c => typeof c === 'string' && c.trim() !== '');
      if (typeof slot?.category !== 'string' || slot.category.trim() === '' || !validConcepts) {
        throw new Error(`Slot ${i + 1} needs a category and at least one concept.`);
      }
    }
    const plan = JSON.stringify(slots.map(({ category, concepts }) => ({ category, concepts })));
    db.prepare(`
      INSERT INTO interview_progress (chapter_id, plan, scores) VALUES (?, ?, '[]')
      ON CONFLICT(chapter_id) DO UPDATE SET plan = excluded.plan, scores = '[]'
    `).run(chapterId, plan);
    return interviewState(chapterId);
  },

  // Start the interview again: clear the finished attempt's plan and scores, and keep its best
  // total. The next attempt starts with planInterview.
  retakeInterview(): InterviewState {
    const chapterId = openInterviewChapterId(this.getCurrentPosition());
    const state = interviewState(chapterId);
    if (!state.finished) {
      throw new Error(state.plan
        ? `The interview is on question ${state.answered + 1} of ${INTERVIEW_QUESTIONS}. A retake starts once every question is scored.`
        : 'There is no finished interview to retake.');
    }
    db.prepare("UPDATE interview_progress SET plan = NULL, scores = '[]' WHERE chapter_id = ?").run(chapterId);
    return interviewState(chapterId);
  },

  // Record one answer's score, 0–5. Questions are scored in order, so a repeated call can't
  // fill the wrong slot. Scoring the last one finishes the attempt and updates the best total.
  logInterviewAnswer(question: number, score: number): InterviewState {
    const chapterId = openInterviewChapterId(this.getCurrentPosition());
    const state = interviewState(chapterId);
    if (!state.plan) throw new Error('The interview has no plan yet. Call plan_interview first.');
    if (state.finished) throw new Error(`Every question is already scored. Retake the interview to answer them again.`);
    if (question !== state.answered + 1) {
      throw new Error(question <= state.answered
        ? `Question ${question} is already scored. The next is question ${state.answered + 1}.`
        : `Questions are scored in order. The next is question ${state.answered + 1}.`);
    }
    if (!Number.isInteger(score) || score < 0 || score > INTERVIEW_QUESTION_MAX) {
      throw new Error(`A score is a whole number from 0 to ${INTERVIEW_QUESTION_MAX}.`);
    }
    const scores = [...state.scores, score];
    let best = state.best_score;
    if (scores.length === INTERVIEW_QUESTIONS) {
      const total = scores.reduce((a, b) => a + b, 0);
      best = best === null ? total : Math.max(best, total);
    }
    db.prepare('UPDATE interview_progress SET scores = ?, best_score = ? WHERE chapter_id = ?').run(JSON.stringify(scores), best, chapterId);
    return interviewState(chapterId);
  },

  // Resolve the chapter's interview with its best total, when the learner chooses to go on. An
  // unfinished retake is dropped: the earlier attempt's best stands. A chapter holds one result.
  logInterviewResult(notes?: string): InterviewResult {
    const chapterId = openInterviewChapterId(this.getCurrentPosition());
    const { best_score } = interviewState(chapterId);
    if (best_score === null) {
      throw new Error('No interview attempt has finished yet. Every question needs a score first.');
    }
    return db.transaction(() => {
      const result = db.prepare(`
        INSERT INTO interview_results (chapter_id, score, total, notes)
        VALUES (?, ?, ?, ?)
      `).run(chapterId, best_score, INTERVIEW_TOTAL, notes || null);
      db.prepare('DELETE FROM interview_progress WHERE chapter_id = ?').run(chapterId);
      return db.prepare('SELECT * FROM interview_results WHERE id = ?').get(result.lastInsertRowid) as InterviewResult;
    })();
  },

  // A part holds one capstone result: completed or skipped, it's final. Counts of completed
  // capstones add up rows, so a second result for a part would count it twice.
  logCapstoneResult(partId: number, completed: boolean, notes?: string): CapstoneResult {
    if (capstoneResolved(partId)) {
      throw new Error(`Part ${partId} already has a capstone result. A part holds one capstone result.`);
    }
    const result = db.prepare(`
      INSERT INTO capstone_results (part_id, completed, notes)
      VALUES (?, ?, ?)
    `).run(partId, completed ? 1 : 0, notes || null);

    return db.prepare('SELECT * FROM capstone_results WHERE id = ?').get(result.lastInsertRowid) as CapstoneResult;
  },

  // Start a tutorial (set progress to in_progress and set current lesson to first)
  startTutorial(): Progress | null {
    const tutorialId = getTutorialId();
    if (!tutorialId) return null;

    const firstLesson = db.prepare(`
      SELECT l.id
      FROM lessons l
      JOIN chapters c ON l.chapter_id = c.id
      JOIN parts p ON c.part_id = p.id
      WHERE p.tutorial_id = ?
      ORDER BY p.sort_order, c.sort_order, l.sort_order
      LIMIT 1
    `).get(tutorialId) as { id: number } | undefined;

    if (!firstLesson) {
      throw new Error(`Tutorial ${tutorialId} has no lessons`);
    }

    db.prepare(`
      UPDATE progress
      SET current_lesson_id = ?, current_section = 'theory', status = 'in_progress', started_at = datetime('now'), updated_at = datetime('now')
      WHERE tutorial_id = ?
    `).run(firstLesson.id, tutorialId);

    return db.prepare('SELECT * FROM progress WHERE tutorial_id = ?').get(tutorialId) as Progress;
  }
};

export default database;
