/**
 * How a send that did not complete is described to sendFunds.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/sendErrors.test.js
 */
import {
  broadcastStep,
  isMaybeSent,
  markMaybeSent,
  notSentError,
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
