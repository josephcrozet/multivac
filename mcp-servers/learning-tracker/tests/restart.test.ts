import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import initSqlJs from 'sql.js';
import type { Curriculum } from '../src/database.js';
import { finishLesson } from './helpers.js';

const curriculum: Curriculum = {
  name: 'Intro Python',
  type: 'programming',
  difficulty_level: 'beginner',
  parts: [
    {
      name: 'Part One',
      difficulty: 1,
      chapters: [{ name: 'Chapter One', lessons: [1, 2].map((n) => ({ name: `Lesson ${n}`, concepts: [{ name: `Concept ${n}` }] })) }],
    },
  ],
};

// A project laid out the way `multivac` makes one, with the data directory at .multivac/ inside
// it, since restarting moves files in the project around it.
test('restarting archives the run and starts the tutorial over', async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), 'multivac-restart-test-'));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  const dataDir = join(projectDir, '.multivac');
  process.env.MULTIVAC_DATA_DIR = dataDir;
  const { database } = await import('../src/database.js');
  const SQL = await initSqlJs();
  const write = (path: string, text: string) => {
    mkdirSync(join(projectDir, path, '..'), { recursive: true });
    writeFileSync(join(projectDir, path), text);
  };
  const now = new Date();
  const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const archiveName = `${today}-intro-python`;

  database.createTutorial(curriculum);
  database.startTutorial();
  finishLesson(database, 9);
  write('.multivac/current-info.md', 'Python 3.14');
  write('exercises/part-1/chapter-1/lesson-1/main.py', 'print("hi")');
  write('exercises/part-1/capstone/CAPSTONE.md', '# Capstone');
  write('book/part-1/chapter-1/lesson-1.md', '# Lesson 1');
  write('beginner-intro-python-certificate.txt', 'Certificate');
  write('.capstone', 'test_command=pytest');
  write('CLAUDE.md', '<!-- multivac-version -->');
  write('notes.txt', 'mine');

  let result: { archive: string; moved: string[] };

  await t.test('the run goes into archive/{date}-{topic}/, laid out like the project', () => {
    result = database.restartTutorial()!;
    assert.equal(result.archive, `archive/${archiveName}`);
    assert.deepEqual(result.moved.sort(), ['.capstone', 'beginner-intro-python-certificate.txt', 'book', 'exercises']);
    const archived = (path: string) => readFileSync(join(projectDir, result.archive, path), 'utf-8');
    assert.equal(archived('exercises/part-1/chapter-1/lesson-1/main.py'), 'print("hi")');
    assert.equal(archived('exercises/part-1/capstone/CAPSTONE.md'), '# Capstone');
    assert.equal(archived('book/part-1/chapter-1/lesson-1.md'), '# Lesson 1');
    assert.equal(archived('beginner-intro-python-certificate.txt'), 'Certificate');
    assert.equal(archived('.capstone'), 'test_command=pytest');
    assert.equal(archived('.multivac/current-info.md'), 'Python 3.14');
    assert.match(archived('.multivac/curriculum.md'), /Lesson 1/);
  });

  await t.test('the learner\'s files leave the project, and the rest stays', () => {
    for (const path of ['exercises', 'book', 'beginner-intro-python-certificate.txt', '.capstone']) {
      assert.equal(existsSync(join(projectDir, path)), false, path);
    }
    assert.equal(readFileSync(join(projectDir, 'CLAUDE.md'), 'utf-8'), '<!-- multivac-version -->');
    assert.equal(readFileSync(join(projectDir, 'notes.txt'), 'utf-8'), 'mine');
    // The tutorial's own description is copied, since the restarted run uses it too.
    assert.equal(readFileSync(join(dataDir, 'current-info.md'), 'utf-8'), 'Python 3.14');
    assert.ok(existsSync(join(dataDir, 'curriculum.md')));
  });

  await t.test('the archived database holds the run as it was', () => {
    const archived = new SQL.Database(readFileSync(join(projectDir, result.archive, '.multivac', 'learning.db')));
    assert.deepEqual(archived.exec('SELECT score FROM quiz_results')[0].values, [[9]]);
    assert.deepEqual(archived.exec("SELECT completed FROM lessons WHERE name = 'Lesson 1'")[0].values, [[1]]);
  });

  await t.test('progress starts over on the same curriculum', () => {
    const pos = database.getCurrentPosition()!;
    assert.equal(pos.current_lesson!.name, 'Lesson 1');
    assert.equal(pos.current_lesson!.completed, 0);
    assert.equal(pos.current_section, 'theory');
    assert.strictEqual(database.getLesson(pos.current_lesson!.id)!.lesson.quiz, null);
    assert.equal(database.getTutorialMetadata()!.status, 'not_started');
  });

  await t.test('a second restart the same day gets its own archive, even with nothing to move', () => {
    const second = database.restartTutorial()!;
    assert.equal(second.archive, `archive/${archiveName}-2`);
    assert.deepEqual(second.moved, []);
    assert.ok(existsSync(join(projectDir, second.archive, '.multivac', 'learning.db')));
    assert.ok(existsSync(join(projectDir, result.archive, 'exercises')));
  });
});
