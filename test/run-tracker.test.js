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

test('does not finish until the run is sealed, even when every watch is in-play', async () => {
  const tracker = createRunTracker();
  tracker.watchStarted();
  tracker.watchInPlay();
  assert.equal(await resolved(tracker.allInPlay), false);

  tracker.seal();
  assert.equal(await resolved(tracker.allInPlay), true);
});

test('finishes only once every started watch has gone in-play', async () => {
  const tracker = createRunTracker();
  tracker.watchStarted();
  tracker.watchStarted();
  tracker.seal();

  tracker.watchInPlay();
  assert.equal(await resolved(tracker.allInPlay), false, 'one watch is still monitored');

  tracker.watchInPlay();
  assert.equal(await resolved(tracker.allInPlay), true);
});

test('counts a watch that goes in-play before it is reported as started', async () => {
  // A market can be in-play while its page is still loading, so the in-play
  // report can come first.
  const tracker = createRunTracker();
  tracker.watchInPlay();
  tracker.watchStarted();
  assert.equal(await resolved(tracker.allInPlay), false);

  tracker.seal();
  assert.equal(await resolved(tracker.allInPlay), true);
});

test('does not finish when no watch was started', async () => {
  const tracker = createRunTracker();
  tracker.seal();
  assert.equal(await resolved(tracker.allInPlay), false);
});
