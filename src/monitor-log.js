// The program's messages go to the console and to a log file, monitor.log, in
// the data directory. Failures are written there too, so they can be read after
// the console has gone. The file is only ever appended to. A log file that cannot
// be written is reported once on the console, and never stops the program.

import { appendFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { formatIsoTime } from './odds-records.js';

export const LOG_FILE_NAME = 'monitor.log';

// One log line: the time, the level and the message, on one line.
export function formatLogLine(time, level, message) {
  const text = String(message).replace(/\s*[\r\n]+\s*/g, ' ');
  return `${time} ${level} ${text}\n`;
}

export function createLog({ dataDir, now = () => new Date(), output = console }) {
  const file = join(dataDir, LOG_FILE_NAME);
  // Writes are queued so the lines stay in the order they were written.
  let queue = Promise.resolve();
  let reportedFileError = false;

  function append(level, message) {
    const line = formatLogLine(formatIsoTime(now()), level, message);
    queue = queue
      .then(async () => {
        await mkdir(dirname(file), { recursive: true });
        await appendFile(file, line, 'utf8');
      })
      .catch((err) => {
        if (reportedFileError) return;
        reportedFileError = true;
        output.error(`Could not write the log file ${file}: ${err.message}`);
      });
  }

  return {
    file,
    info(message) {
      output.log(message);
      append('INFO', message);
    },
    warning(message) {
      output.warn(`Warning: ${message}`);
      append('WARNING', message);
    },
    error(message) {
      output.error(message);
      append('ERROR', message);
    },
    // Resolves once every line written so far is on disk, or its failure has been
    // reported. Call it before the process exits.
    flush() {
      return queue;
    },
  };
}
