import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { database as Database, InterviewSlot } from '../src/database.js';

// Open the database in a new temporary data directory, removed when the test ends. The module
// reads MULTIVAC_DATA_DIR when it's first imported, and node --test runs each test file in its
// own process, so each file gets its own database. `before` runs first, to put a database file in
// place for the module to open.
export async function openTestDatabase(
  t: { after: (fn: () => void) => void },
  name: string,
  before?: (tmpDir: string) => void,
) {
  const tmpDir = mkdtempSync(join(tmpdir(), `multivac-${name}-test-`));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  before?.(tmpDir);
  process.env.MULTIVAC_DATA_DIR = tmpDir;
  const { database } = await import('../src/database.js');
  return { database, tmpDir };
}

// Take the current lesson through its sections, record its quiz, and complete it. Each step must
// succeed, so a test that relies on this fails at the step that broke.
export function finishLesson(database: typeof Database, score = 12, missedConceptIds: number[] = []) {
  assert.equal(database.advanceSection()!.advanced, true); // theory → exercise
  assert.equal(database.advanceSection()!.advanced, true); // exercise → quiz
  database.logQuizResult(score, 12, missedConceptIds);
  assert.equal(database.advanceSection()!.advanced, true); // quiz → socratic
  assert.equal(database.completeLesson()!.completed, true);
}

// A valid 8-slot interview plan.
export const interviewPlan: InterviewSlot[] = ['Write', 'Implement', 'Create', 'Design', 'Debug', 'Refactor', 'Test', 'Explain']
  .map((category) => ({ category, concepts: ['A concept'] }));

// Eight question scores (0–5 each) that add up to the given total, out of 40.
export function interviewScores(total: number): number[] {
  return Array.from({ length: 8 }, (_, i) => Math.max(0, Math.min(5, total - 5 * i)));
}

// Run the current chapter's mock interview to the given total and resolve it.
export function runInterview(database: typeof Database, total: number, notes?: string) {
  database.planInterview(interviewPlan);
  interviewScores(total).forEach((score, i) => database.logInterviewAnswer(i + 1, score));
  return database.logInterviewResult(notes);
}
