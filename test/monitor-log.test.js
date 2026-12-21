import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLog, formatLogLine, LOG_FILE_NAME } from '../src/monitor-log.js';

const NOW = new Date('2026-12-19T14:20:05.123Z');
const TIME = '2026-12-19T14:20:05.123+00:00';

// A console that keeps what it is given, instead of printing it.
function fakeConsole() {
  const calls = { log: [], warn: [], error: [] };
  return {
    calls,
    log: (message) => calls.log.push(message),
    warn: (message) => calls.warn.push(message),
    error: (message) => calls.error.push(message),
  };
}

test('formats a log line with the time, the level and the message on one line', () => {
  assert.equal(
    formatLogLine(TIME, 'WARNING', 'first line\nsecond line'),
    `${TIME} WARNING first line second line\n`
  );
});

test('writes each message to the console and appends it to monitor.log, in order', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'log-'));
  const output = fakeConsole();
  try {
    const log = createLog({ dataDir, now: () => NOW, output });
    log.info('Monitoring 2 win market(s).');
    log.warning('Cannot read odds for 1.267008378.\nThe page layout may have changed.');
    log.error('Unexpected error: boom');
    await log.flush();

    assert.equal(log.file, join(dataDir, LOG_FILE_NAME));
    assert.equal(
      await readFile(log.file, 'utf8'),
      [
        `${TIME} INFO Monitoring 2 win market(s).`,
        `${TIME} WARNING Cannot read odds for 1.267008378. The page layout may have changed.`,
        `${TIME} ERROR Unexpected error: boom`,
        '',
      ].join('\n')
    );
    assert.deepEqual(output.calls.log, ['Monitoring 2 win market(s).']);
    assert.deepEqual(output.calls.warn, [
      'Warning: Cannot read odds for 1.267008378.\nThe page layout may have changed.',
    ]);
    assert.deepEqual(output.calls.error, ['Unexpected error: boom']);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test('a log file that cannot be written is reported once, and does not stop the program', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'log-'));
  // A file where the data directory should be, so the log cannot be created.
  const blocker = join(dataDir, 'blocker');
  await writeFile(blocker, 'not a directory');
  const output = fakeConsole();
  try {
    const log = createLog({ dataDir: blocker, now: () => NOW, output });
    log.info('first');
    log.warning('second');
    log.info('third');
    await log.flush();

    assert.equal(output.calls.error.length, 1);
    assert.match(output.calls.error[0], /Could not write the log file/);
    assert.deepEqual(output.calls.log, ['first', 'third']);
    assert.deepEqual(output.calls.warn, ['Warning: second']);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
