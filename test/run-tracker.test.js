import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunTracker } from '../src/monitor.js';

// Whether `promise` has resolved, after letting pending work run.
async function resolved(promise) {
  let done = false;
  promise.then(() => {
    done = true;
  });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

test('does not finish until the run is sealed, even when every watch has stopped', async () => {
  const tracker = createRunTracker();
  tracker.watchStarted();
  tracker.watchStopped();
  assert.equal(await resolved(tracker.allStopped), false);

  tracker.seal();
  assert.equal(await resolved(tracker.allStopped), true);
});

test('finishes only once every started watch has stopped', async () => {
  const tracker = createRunTracker();
  tracker.watchStarted();
  tracker.watchStarted();
  tracker.seal();

  tracker.watchStopped();
  assert.equal(await resolved(tracker.allStopped), false, 'one watch is still monitored');

  tracker.watchStopped();
  assert.equal(await resolved(tracker.allStopped), true);
});

test('counts a watch that stops before it is reported as started', async () => {
  // A market can be in-play, or its tab can crash, while its page is still
  // loading, so the stop can be reported first.
  const tracker = createRunTracker();
  tracker.watchStopped();
  tracker.watchStarted();
  assert.equal(await resolved(tracker.allStopped), false);

  tracker.seal();
  assert.equal(await resolved(tracker.allStopped), true);
});

test('does not finish when no watch was started', async () => {
  const tracker = createRunTracker();
  tracker.seal();
  assert.equal(await resolved(tracker.allStopped), false);
});
