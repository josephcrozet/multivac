import { test } from 'node:test';
import assert from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

// A project laid out the way `multivac` makes one, since restoring moves files in the project.
test('restoring an archived run swaps it with the run in progress', async (t) => {
  const projectDir = mkdtempSync(join(tmpdir(), 'multivac-restore-test-'));
  t.after(() => rmSync(projectDir, { recursive: true, force: true }));
  process.env.MULTIVAC_DATA_DIR = join(projectDir, '.multivac');
  const { database } = await import('../src/database.js');
  const SQL = await initSqlJs();
  const write = (path: string, text: string) => {
    mkdirSync(join(projectDir, path, '..'), { recursive: true });
    writeFileSync(join(projectDir, path), text);
  };
  const read = (path: string) => readFileSync(join(projectDir, path), 'utf-8');
  const archives = () => readdirSync(join(projectDir, 'archive')).sort();
  const quizScore = () => database.getLesson(database.getCurrentPosition()!.current_lesson!.id)!.lesson.quiz?.score ?? null;

  // The first run: lesson 1 cleared with 9/12, then archived by a restart.
  database.createTutorial(curriculum);
  database.startTutorial();
  finishLesson(database, 9);
  write('exercises/lesson-1/main.py', 'first run');
  write('book/lesson-1.md', 'first book');
  const first = database.restartTutorial()!.archive.slice('archive/'.length);

  // The second run: lesson 1 cleared with 12/12.
  database.startTutorial();
  finishLesson(database, 12);
  write('exercises/lesson-1/main.py', 'second run');

  await t.test('an archived run is listed with where it stood', async () => {
    const runs = database.listArchives();
    assert.deepEqual(runs, [{
      name: first, archived_on: first.slice(0, 10), status: 'in_progress',
      lessons_cleared: 1, total_lessons: 2, position: { part: 1, chapter: 1, lesson: 1 }, rank: null,
    }]);
  });

  await t.test('a name that isn\'t an archived run is refused, and nothing changes', async () => {
    // A path that leads to a real archive is refused too: a name is a folder in archive/, nothing else.
    for (const name of ['no-such-run', '../.multivac', '', '.', `../archive/${first}`]) {
      assert.throws(() => database.restoreArchive(name), /no archived run named/);
    }
    assert.equal(read('exercises/lesson-1/main.py'), 'second run');
    assert.deepEqual(archives(), [first]);
  });

  let second = '';

  await t.test('restoring archives the run in progress, then brings the chosen one back', async () => {
    const result = database.restoreArchive(first);
    assert.equal(result.restored.name, first);
    assert.ok(result.archive);
    second = result.archive!.slice('archive/'.length);
    assert.deepEqual(archives(), [second]);
    assert.equal(read('exercises/lesson-1/main.py'), 'first run');
    assert.equal(read('book/lesson-1.md'), 'first book');
    assert.equal(read(join(result.archive!, 'exercises/lesson-1/main.py')), 'second run');
  });

  await t.test('the restored run\'s progress is the one in use, and saved', () => {
    assert.equal(quizScore(), 9);
    const saved = new SQL.Database(readFileSync(join(projectDir, '.multivac', 'learning.db')));
    assert.deepEqual(saved.exec('SELECT score FROM quiz_results')[0].values, [[9]]);
    const archived = new SQL.Database(readFileSync(join(projectDir, 'archive', second, '.multivac', 'learning.db')));
    assert.deepEqual(archived.exec('SELECT score FROM quiz_results')[0].values, [[12]]);
  });

  await t.test('a run can be swapped back the same way', async () => {
    const result = database.restoreArchive(second);
    assert.equal(quizScore(), 12);
    assert.equal(read('exercises/lesson-1/main.py'), 'second run');
    assert.deepEqual(archives(), [result.archive!.slice('archive/'.length)]);
  });

  await t.test('a file already in the project stops the restore before anything moves', async () => {
    const [archived] = archives();
    write(join('archive', archived, 'notes.txt'), 'archived notes');
    write('notes.txt', 'current notes');
    assert.throws(() => database.restoreArchive(archived), /already has notes.txt/);
    assert.equal(read('exercises/lesson-1/main.py'), 'second run');
    assert.equal(quizScore(), 12);
    assert.deepEqual(archives(), [archived]);
    rmSync(join(projectDir, 'notes.txt'));
    rmSync(join(projectDir, 'archive', archived, 'notes.txt'));
  });

  await t.test('a brand-new run isn\'t archived when a run is restored over it', async () => {
    database.restartTutorial(); // nothing started, nothing in the project
    const before = archives();
    const result = database.restoreArchive(before[before.length - 1]);
    assert.equal(result.archive, null);
    assert.equal(archives().length, before.length - 1);
  });

  await t.test('an archive from an older schema is migrated when it\'s listed and restored', async () => {
    database.restartTutorial();
    const [archived] = archives().filter((name) => existsSync(join(projectDir, 'archive', name, '.multivac', 'learning.db')));
    // Make the archive's database look like schema version 4, before interview_progress existed.
    const path = join(projectDir, 'archive', archived, '.multivac', 'learning.db');
    const old = new SQL.Database(readFileSync(path));
    old.exec('DROP TABLE interview_progress; UPDATE schema_version SET version = 4;');
    writeFileSync(path, Buffer.from(old.export()));

    const listed = (database.listArchives()).find((run) => run.name === archived);
    assert.ok(listed);
    // Listing reads the archive in memory and never writes it back.
    assert.deepEqual(new SQL.Database(readFileSync(path)).exec('SELECT version FROM schema_version')[0].values, [[4]]);

    database.restoreArchive(archived);
    const saved = new SQL.Database(readFileSync(join(projectDir, '.multivac', 'learning.db')));
    assert.deepEqual(saved.exec('SELECT version FROM schema_version')[0].values, [[5]]);
    assert.deepEqual(saved.exec("SELECT COUNT(*) FROM sqlite_master WHERE name = 'interview_progress'")[0].values, [[1]]);
  });

  await t.test('archived runs are listed newest first', async () => {
    // Same-day archives are numbered in order, so the newest has the highest number.
    const older = database.restartTutorial()!.archive.slice('archive/'.length);
    const newer = database.restartTutorial()!.archive.slice('archive/'.length);
    const names = (database.listArchives()).map((run) => run.name);
    assert.ok(names.indexOf(newer) < names.indexOf(older), `${newer} before ${older} in ${names.join(', ')}`);
    assert.equal(names[0], newer);
  });
});
