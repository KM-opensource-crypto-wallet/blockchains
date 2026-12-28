/**
 * The calls every start makes: repeated until they worked, never while the
 * device is offline or the app is in the background.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/retryingTasks.test.js
 */
import {
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  TIME_LIMIT_MS,
  createRetryingTasks,
  getRetryDelay,
} from 'dok-wallet-blockchain-networks/helper/retryingTasks';

const MINUTE = 60 * 1000;
const fail = () => Promise.reject(new Error('Network Error'));

let tasks;
const start = list => {
  tasks = createRetryingTasks(list);
  tasks.start();
};
const pass = ms => jest.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  jest.useFakeTimers();
  // The longest wait of each step, so the times below are exact.
  jest.spyOn(Math, 'random').mockReturnValue(1);
});
afterEach(() => {
  tasks?.stop();
  tasks = null;
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('getRetryDelay', () => {
  it('doubles from 2 seconds up to 5 minutes', () => {
    const delays = [1, 2, 3, 4, 8, 9, 50, 5000].map(n => getRetryDelay(n));
    expect(delays).toEqual([
      2000,
      4000,
      8000,
      16000,
      256000,
      RETRY_MAX_MS,
      RETRY_MAX_MS,
      RETRY_MAX_MS,
    ]);
  });

  it('spreads the devices over the second half of each step', () => {
    Math.random.mockReturnValue(0);
    expect(getRetryDelay(3)).toBe(4000);
    Math.random.mockReturnValue(0.5);
    expect(getRetryDelay(3)).toBe(6000);
  });
});

describe('createRetryingTasks', () => {
  it('asks at the start, and once only when it worked', async () => {
    const run = jest.fn(async () => {});
    start([{run}]);
    await pass(0);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(24 * 60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('repeats a failed call after 2, 4 and 8 seconds, then stops', async () => {
    const run = jest
      .fn(async () => {})
      .mockImplementationOnce(fail)
      .mockImplementationOnce(fail)
      .mockImplementationOnce(fail);
    start([{run}]);
    await pass(0);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(1999);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(4000);
    expect(run).toHaveBeenCalledTimes(3);
    await pass(8000);
    expect(run).toHaveBeenCalledTimes(4);
    await pass(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('counts a call that throws at once as failed too', async () => {
    const run = jest.fn(() => {
      throw new Error('no store');
    });
    start([{run}]);
    await pass(0);
    await pass(2000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('one failing call does not hold up the others', async () => {
    const good = jest.fn(async () => {});
    start([{run: fail}, {run: good}]);
    await pass(0);
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('asks again after refreshMs, counted from the last answer', async () => {
    const run = jest.fn(async () => {});
    start([{run, refreshMs: 10 * MINUTE}]);
    await pass(0);
    await pass(10 * MINUTE - 1);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(1);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(10 * MINUTE);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('a refresh that failed is repeated like a first call', async () => {
    const run = jest.fn(async () => {});
    start([{run, refreshMs: 10 * MINUTE}]);
    await pass(0);
    run.mockImplementationOnce(fail);
    await pass(10 * MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
    await pass(2000);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('gives up on a call without an answer, and asks again', async () => {
    const run = jest.fn(() => new Promise(() => {}));
    start([{run}]);
    await pass(TIME_LIMIT_MS);
    expect(run).toHaveBeenCalledTimes(1);
    await pass(2000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('never runs one call twice at the same time', async () => {
    let answer;
    const run = jest.fn(
      () =>
        new Promise(resolve => {
          answer = resolve;
        }),
    );
    start([{run, refreshMs: MINUTE}]);
    await pass(0);
    tasks.setPaused(true);
    tasks.setPaused(false);
    tasks.start();
    await pass(10 * 1000);
    expect(run).toHaveBeenCalledTimes(1);
    answer();
    await pass(MINUTE);
    expect(run).toHaveBeenCalledTimes(2);
  });

  describe('offline or in the background', () => {
    it('asks nothing while paused, however long it takes', async () => {
      const run = jest.fn(fail);
      start([{run}]);
      await pass(0);
      tasks.setPaused(true);
      await pass(24 * 60 * MINUTE);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('started offline: asks as soon as the internet is there', async () => {
      const run = jest.fn(async () => {});
      tasks = createRetryingTasks([{run}]);
      tasks.setPaused(true);
      tasks.start();
      await pass(60 * MINUTE);
      expect(run).not.toHaveBeenCalled();
      tasks.setPaused(false);
      await pass(0);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('a call that ended in the pause is not repeated in it', async () => {
      let refuse;
      const run = jest.fn(
        () =>
          new Promise((resolve, reject) => {
            refuse = reject;
          }),
      );
      start([{run}]);
      await pass(0);
      tasks.setPaused(true);
      refuse(new Error('Network Error'));
      await pass(60 * MINUTE);
      expect(run).toHaveBeenCalledTimes(1);
      tasks.setPaused(false);
      await pass(0);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('waited for 5 minutes: does not go on waiting once it is back', async () => {
      const run = jest.fn(fail);
      start([{run}]);
      // 2 + 4 + ... : the wait has grown to its longest.
      await pass(30 * MINUTE);
      const before = run.mock.calls.length;
      tasks.setPaused(true);
      await pass(5000);
      tasks.setPaused(false);
      await pass(0);
      expect(run).toHaveBeenCalledTimes(before + 1);
      // And the waiting starts again at 2 seconds.
      await pass(2000);
      expect(run).toHaveBeenCalledTimes(before + 2);
    });

    it('a connection that comes and goes does not flood the server', async () => {
      const run = jest.fn(fail);
      start([{run}]);
      await pass(0);
      for (let i = 0; i < 100; i++) {
        tasks.setPaused(true);
        tasks.setPaused(false);
        await pass(10);
      }
      expect(run).toHaveBeenCalledTimes(1);
      await pass(RETRY_BASE_MS);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('back after an hour: an old answer is asked for at once', async () => {
      const run = jest.fn(async () => {});
      start([{run, refreshMs: 10 * MINUTE}]);
      await pass(0);
      tasks.setPaused(true);
      await pass(60 * MINUTE);
      expect(run).toHaveBeenCalledTimes(1);
      tasks.setPaused(false);
      await pass(0);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('back after a minute: waits for the rest of the time', async () => {
      const run = jest.fn(async () => {});
      start([{run, refreshMs: 10 * MINUTE}]);
      await pass(0);
      tasks.setPaused(true);
      await pass(MINUTE);
      tasks.setPaused(false);
      await pass(9 * MINUTE - 1);
      expect(run).toHaveBeenCalledTimes(1);
      await pass(1);
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('a clock set back by a year does not switch the check off', async () => {
      const run = jest.fn(async () => {});
      start([{run, refreshMs: 10 * MINUTE}]);
      await pass(0);
      tasks.setPaused(true);
      jest.setSystemTime(Date.now() - 365 * 24 * 60 * MINUTE);
      tasks.setPaused(false);
      await pass(10 * MINUTE);
      expect(run).toHaveBeenCalledTimes(2);
    });
  });

  it('stop ends everything, also a call that is on its way', async () => {
    const run = jest.fn(fail);
    start([{run}]);
    tasks.stop();
    await pass(60 * MINUTE);
    expect(run).not.toHaveBeenCalled();
    tasks.start();
    await pass(0);
    tasks.stop();
    await pass(60 * MINUTE);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
