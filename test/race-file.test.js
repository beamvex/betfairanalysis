import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RaceFile } from '../src/race-file.js';

async function tempDir() {
  return mkdtemp(join(tmpdir(), 'race-file-'));
}

const line = (name, odds) => ({
  time: '2026-12-19T14:20:01.000+00:00',
  runner: { saddleCloth: '5', name },
  back: { odds, available: 100 },
  lay: null,
});

test('creates the folders, appends records in order and keeps earlier lines', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, '2026', '12', '19', 'ascot', '1420.json');
    const race = new RaceFile(file);
    assert.equal((await race.lastState()).size, 0, 'no file yet');

    // Several writes at once still land in the order they were asked for.
    await Promise.all([
      race.append([line('Soldier Reeves', 3.35)]),
      race.append([line('Feet Of A Dancer', 5.3), line('Impose Toi', 9)]),
      race.append([]),
    ]);
    await race.append([line('Soldier Reeves', 3.4)]);

    const lines = (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(
      lines.map((r) => [r.runner.name, r.back.odds]),
      [
        ['Soldier Reeves', 3.35],
        ['Feet Of A Dancer', 5.3],
        ['Impose Toi', 9],
        ['Soldier Reeves', 3.4],
      ]
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a new process appends to the existing file and reads back the last state', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'race.json');
    const first = new RaceFile(file);
    await first.append([line('Soldier Reeves', 3.35)]);
    const before = await readFile(file, 'utf8');

    const second = new RaceFile(file);
    const state = await second.lastState();
    assert.deepEqual(state.get('5|Soldier Reeves'), { back: { odds: 3.35, available: 100 }, lay: null });

    await second.append([line('Soldier Reeves', 3.4)]);
    const after = await readFile(file, 'utf8');
    assert.ok(after.startsWith(before), 'the earlier record is untouched');
    assert.equal(after.split('\n').filter(Boolean).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('starts a new line when an earlier run stopped part way through one', async () => {
  const dir = await tempDir();
  try {
    const file = join(dir, 'race.json');
    await mkdir(dir, { recursive: true });
    await writeFile(file, `${JSON.stringify(line('Soldier Reeves', 3.35))}\n{"time":"2026-12-19T14:2`);

    const race = new RaceFile(file);
    await race.append([line('Feet Of A Dancer', 5.3)]);

    const lines = (await readFile(file, 'utf8')).split('\n');
    assert.equal(lines[1], '{"time":"2026-12-19T14:2', 'the partial line is kept as it was');
    assert.equal(JSON.parse(lines[2]).runner.name, 'Feet Of A Dancer');

    const state = await new RaceFile(file).lastState();
    assert.deepEqual([...state.keys()], ['5|Soldier Reeves', '5|Feet Of A Dancer']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
