// Reads and appends one race file of odds records (JSON Lines). Records are only
// ever appended. The file is never rewritten or truncated, so records from
// earlier races, days and runs are kept.

import { appendFile, mkdir, open, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { lastStateFromLines } from './odds-records.js';

export class RaceFile {
  constructor(file) {
    this.file = file;
    this.queue = Promise.resolve();
    this.checkedEnd = false;
  }

  // The last state of each runner already in the file. Empty when there is no
  // file yet.
  async lastState() {
    let text;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return new Map();
      throw err;
    }
    return lastStateFromLines(text);
  }

  // Appends the records in the order given. Writes are queued, so records from
  // several market pages keep their order. Resolves once they are on disk.
  append(records) {
    if (records.length === 0) return Promise.resolve();
    const text = records.map((record) => `${JSON.stringify(record)}\n`).join('');
    const write = this.queue.then(() => this.write(text));
    this.queue = write.catch(() => {});
    return write;
  }

  async write(text) {
    await mkdir(dirname(this.file), { recursive: true });
    // If an earlier run stopped part way through a line, start on a new line so
    // the new record is not glued to the partial one.
    let prefix = '';
    if (!this.checkedEnd) {
      prefix = (await endsMidLine(this.file)) ? '\n' : '';
      this.checkedEnd = true;
    }
    await appendFile(this.file, prefix + text, 'utf8');
  }
}

async function endsMidLine(file) {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
  try {
    const { size } = await handle.stat();
    if (size === 0) return false;
    const last = Buffer.alloc(1);
    await handle.read(last, 0, 1, size - 1);
    return last[0] !== 0x0a;
  } finally {
    await handle.close();
  }
}
