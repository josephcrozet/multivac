import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Restarting moves files in the project around the data directory, so it only runs when the data
// directory is a project's .multivac folder. This one is a folder named `data`, inside a temporary
// folder of the test's own, so nothing outside it is touched even if the guard fails.
test('restarting refuses when the data directory is not a project\'s .multivac folder', async (t) => {
  const parentDir = mkdtempSync(join(tmpdir(), 'multivac-restart-guard-test-'));
  t.after(() => rmSync(parentDir, { recursive: true, force: true }));
  mkdirSync(join(parentDir, 'exercises'));
  writeFileSync(join(parentDir, 'exercises', 'work.txt'), 'kept');
  process.env.MULTIVAC_DATA_DIR = join(parentDir, 'data');
  const { database } = await import('../src/database.js');

  database.createTutorial({
    name: 'Guard',
    type: 'general',
    difficulty_level: 'beginner',
    parts: [{ name: 'Part', difficulty: 1, chapters: [{ name: 'Chapter', lessons: [{ name: 'Lesson', concepts: [{ name: 'Concept' }] }] }] }],
  });
  database.startTutorial();

  assert.throws(() => database.restartTutorial(), /isn't a project's .multivac folder/);
  assert.deepEqual(readdirSync(parentDir).sort(), ['data', 'exercises']);
  assert.ok(existsSync(join(parentDir, 'exercises', 'work.txt')));
  assert.equal(database.getTutorialMetadata()!.status, 'in_progress');
});
