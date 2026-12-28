/**
 * How a send that did not complete is described to sendFunds.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/sendErrors.test.js
 */
import {
  broadcastStep,
  broadcastToServers,
  isMaybeSent,
  isServerRefusal,
  markMaybeSent,
  notSentError,
  waitForSent,
} from 'dok-wallet-blockchain-networks/helper/sendErrors';

describe('sendErrors', () => {
  it('marks anything the broadcast step throws as maybe sent', async () => {
    const lost = new Error('socket hang up');
    const error = await broadcastStep(async () => {
      throw lost;
    }).catch(e => e);
    expect(error).toBe(lost);
    expect(isMaybeSent(error)).toBe(true);
  });

  it('leaves a clear refusal by the node unmarked', async () => {
    const refused = Object.assign(new Error('1010: Invalid Transaction'), {
      refused: true,
    });
    const error = await broadcastStep(
      async () => {
        throw refused;
      },
      e => e.refused,
    ).catch(e => e);
    expect(isMaybeSent(error)).toBe(false);
  });

  it('passes the broadcast answer through', async () => {
    await expect(broadcastStep(async () => '0xhash')).resolves.toBe('0xhash');
  });

  it('turns a thrown value that is not an Error into one', () => {
    const error = markMaybeSent('timeout');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('timeout');
    expect(isMaybeSent(error)).toBe(true);
  });

  it('describes a refusal before signing for the user', () => {
    expect(notSentError('No receiver.')).toMatchObject({
      message: 'No receiver.',
      userTitle: 'Transaction not sent',
    });
    expect(isMaybeSent(new Error('x'))).toBe(false);
  });
});

describe('broadcastToServers', () => {
  const lost = () => new Error('Network Error');
  const refused = status =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      response: {status},
    });
  // One server after the other, each with its own answer.
  const run = (...answers) => {
    const send = jest.fn(async index => {
      if (answers[index] instanceof Error) {
        throw answers[index];
      }
      return answers[index];
    });
    return {
      send,
      result: broadcastToServers(
        answers.map((_, index) => index),
        send,
        isServerRefusal,
        'own-id',
      ).catch(e => e),
    };
  };

  it('stops at the first server that takes the payment', async () => {
    const {send, result} = run(refused(400), 'txid', 'other');
    await expect(result).resolves.toBe('txid');
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('says "not sent" only when every server refused, with the last reason', async () => {
    const last = refused(422);
    const error = await run(refused(400), last).result;
    expect(error).toBe(last);
    expect(isMaybeSent(error)).toBe(false);
  });

  it.each([
    ['before', [lost(), refused(400)]],
    ['after', [refused(400), lost()]],
  ])(
    'says "may have been sent" when one answer was lost %s a refusal',
    async (_, answers) => {
      const error = await run(...answers).result;
      expect(isMaybeSent(error)).toBe(true);
      expect(error.txHash).toBe('own-id');
    },
  );

  it.each([
    [400, true],
    [404, true],
    [429, true],
    [408, false],
    [500, false],
    [504, false],
    [undefined, false],
  ])('reads HTTP %s as refused: %s', (status, expected) => {
    expect(isServerRefusal({response: {status}})).toBe(expected);
  });

  it('reads the refusal our backend passes on inside its own 500', () => {
    const relayed = message => ({response: {status: 500, data: {message}}});
    expect(
      isServerRefusal(relayed('Request failed with status code 400')),
    ).toBe(true);
    expect(
      isServerRefusal(relayed('Request failed with status code 502')),
    ).toBe(false);
    expect(isServerRefusal(relayed('timeout of 30000ms exceeded'))).toBe(false);
  });
});

describe('waitForSent', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => jest.restoreAllMocks());

  it('passes an answer through', async () => {
    const failed = {status: 'failed'};
    await expect(waitForSent(async () => failed)).resolves.toBe(failed);
    await expect(waitForSent(async () => true)).resolves.toBe(true);
  });

  it.each([
    ['a lost answer', () => Promise.reject(new Error('429'))],
    ['a thrown text', () => Promise.reject('timeout')],
    ['no way to look', async () => null],
    ['nothing at all', async () => undefined],
  ])('says "pending" after %s, never failed', async (_, wait) => {
    await expect(waitForSent(wait)).resolves.toBe('pending');
  });

  it('keeps an error that is an answer', async () => {
    const cancelled = Object.assign(new Error('transaction was cancelled'), {
      isOutcome: true,
    });
    await expect(
      waitForSent(async () => {
        throw cancelled;
      }),
    ).rejects.toBe(cancelled);
  });
});
