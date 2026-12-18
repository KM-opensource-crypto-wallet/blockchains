/**
 * The Add Token form's contract lookup: 0 decimals are kept, an address that
 * is not a token gives an error, and an answer for an address that is no
 * longer in the field is dropped.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tokenLookup.test.js
 */
import {createTokenLookup} from 'dok-wallet-blockchain-networks/helper/tokenLookup';

const chainWith = answers => ({
  isValidAddress: ({address}) => address !== 'bad',
  getContract: ({contractAddress}) => answers[contractAddress](),
});
const token = decimals => async () => ({
  name: 'Points',
  symbol: 'PTS',
  decimals,
});

describe('createTokenLookup', () => {
  it('keeps 0 decimals', async () => {
    const lookup = createTokenLookup();
    const result = await lookup('t0', chainWith({t0: token(0n)}));
    expect(result).toEqual({
      fields: {name: 'Points', symbol: 'PTS', decimal: '0', icon: ''},
    });
  });

  it('leaves decimals empty when the contract gives none, so Add stays off', async () => {
    const lookup = createTokenLookup();
    const result = await lookup('t', chainWith({t: token(undefined)}));
    expect(result.fields.decimal).toBe('');
    const odd = await lookup('t', chainWith({t: token('x')}));
    expect(odd.fields.decimal).toBe('');
  });

  it('gives an error for an address that is not a token', async () => {
    const lookup = createTokenLookup();
    expect(await lookup('bad', chainWith({}))).toEqual({error: true});
    const noName = await lookup('t', chainWith({t: async () => ({})}));
    expect(noName).toEqual({error: true});
  });

  it('drops the answer of an older lookup', async () => {
    let finishOld;
    const chain = chainWith({
      old: () =>
        new Promise(resolve => {
          finishOld = () => resolve({name: 'Old', symbol: 'OLD', decimals: 18});
        }),
      new: token(0),
    });
    const lookup = createTokenLookup();
    const first = lookup('old', chain);
    const second = await lookup('new', chain);
    finishOld();
    expect(await first).toBeNull();
    expect(second.fields.decimal).toBe('0');
  });
});
