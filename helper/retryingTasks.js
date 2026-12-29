/*
 * The calls every start of the app makes (is it disabled, the store version,
 * the server list, news, ...). One that fails is repeated until it worked, so
 * a start without internet misses nothing once the internet is back.
 *
 * Platform-free: each app says when it is offline or in the background
 * (`setPaused`).
 */

// First wait after a failure; it doubles with each further one.
export const RETRY_BASE_MS = 2 * 1000;
export const RETRY_MAX_MS = 5 * 60 * 1000;
// A call without an answer by then counts as failed.
export const TIME_LIMIT_MS = 60 * 1000;

/**
 * The random half keeps the devices apart: after an outage they would all ask
 * in the same second, and bring the server down again.
 */
export const getRetryDelay = failures => {
  const delay = Math.min(RETRY_BASE_MS * 2 ** (failures - 1), RETRY_MAX_MS);
  return delay / 2 + (delay / 2) * Math.random();
};

const withTimeLimit = async promise => {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('No answer')), TIME_LIMIT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/**
 * @param tasks `[{run, refreshMs}]`. `run` gives a promise that rejects when
 *   the call failed: an error it swallows is never repeated. `refreshMs`: ask
 *   again that long after an answer; without it one answer is enough.
 */
export const createRetryingTasks = tasks => {
  const jobs = tasks.map(({run, refreshMs = null}) => ({
    run,
    refreshMs,
    failures: 0,
    // From `endedAt` to the next call; null = none.
    waitMs: 0,
    endedAt: 0,
    isRunning: false,
    timer: null,
  }));
  let isPaused = false;
  let isStopped = true;

  const plan = job => {
    clearTimeout(job.timer);
    if (isStopped || isPaused || job.isRunning || job.waitMs === null) {
      return;
    }
    // The clock of the device can be changed: never longer than the wait itself.
    const passed = Math.max(Date.now() - job.endedAt, 0);
    job.timer = setTimeout(() => runJob(job), Math.max(job.waitMs - passed, 0));
  };

  const runJob = async job => {
    job.isRunning = true;
    try {
      await withTimeLimit(job.run());
      job.failures = 0;
      job.waitMs = job.refreshMs;
    } catch (e) {
      job.failures += 1;
      job.waitMs = getRetryDelay(job.failures);
    }
    job.isRunning = false;
    job.endedAt = Date.now();
    plan(job);
  };

  return {
    start: () => {
      isStopped = false;
      jobs.forEach(plan);
    },
    stop: () => {
      isStopped = true;
      jobs.forEach(job => clearTimeout(job.timer));
    },
    /** `true` while the device is offline or the app is in the background. */
    setPaused: paused => {
      if (paused === isPaused) {
        return;
      }
      isPaused = paused;
      jobs.forEach(job => {
        // Back: what failed before says nothing about now. The short wait stays,
        // for a connection that comes and goes.
        if (!paused && job.failures) {
          job.failures = 0;
          job.waitMs = Math.min(job.waitMs, RETRY_BASE_MS);
        }
        plan(job);
      });
    },
  };
};
