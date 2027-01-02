// Mock the blockchain helper so the test stays isolated from native modules
// (the real helper/index.js pulls in react-native-device-info, ethers, etc.).
jest.mock('dok-wallet-blockchain-networks/helper', () => {
  const EVM_CHAINS = [
    'ethereum',
    'binance_smart_chain',
    'polygon',
    'base',
    'arbitrum',
    'optimism',
    'optimism_binance_smart_chain',
    'avalanche',
    'fantom',
    'gnosis',
    'viction',
    'linea',
    'zksync',
    'ethereum_classic',
    'ethereum_pow',
    'kava',
    'ink',
    'sei',
    'hyperliquid',
    'robinhood',
    'arc',
  ];
  return {
    isEVMChain: chain_name => EVM_CHAINS.includes(chain_name),
    isBitcoinChain: chain_name =>
      [
        'bitcoin',
        'bitcoin_legacy',
        'bitcoin_segwit',
        'bitcoin_taproot',
      ].includes(chain_name),
  };
});

import {
  findLookalikeAddress,
  getAddressGroupKey,
  getCommonAffixLengths,
  toUsualEvmAddress,
} from './addressPoisoning';

// A trusted address and a lookalike sharing first-6 (0x + 4) and last-6 chars.
const TRUSTED = '0xAbCdEf1111111111111111111111111111abcdef';
const LOOKALIKE = '0xAbCdEf9999999999999999999999999999abcdef';
const DIFFERENT_PREFIX = '0x123456111111111111111111111111111111abcdef';
const DIFFERENT_SUFFIX = '0xAbCdEf1111111111111111111111111111123456';

describe('getAddressGroupKey', () => {
  it('buckets all EVM chains under "evm"', () => {
    expect(getAddressGroupKey('ethereum')).toBe('evm');
    expect(getAddressGroupKey('polygon')).toBe('evm');
    expect(getAddressGroupKey('arbitrum')).toBe('evm');
  });

  it('keys non-EVM chains by chain_name', () => {
    expect(getAddressGroupKey('solana')).toBe('solana');
    expect(getAddressGroupKey('tron')).toBe('tron');
    expect(getAddressGroupKey('bitcoin_cash')).toBe('bitcoin_cash');
  });

  it('buckets the kinds of Bitcoin address together', () => {
    ['bitcoin', 'bitcoin_legacy', 'bitcoin_segwit', 'bitcoin_taproot'].forEach(
      chain => expect(getAddressGroupKey(chain)).toBe('bitcoin'),
    );
  });
});

describe('getCommonAffixLengths', () => {
  it('measures the full shared prefix and suffix, not just the threshold', () => {
    const a = '0xdead1234aaaaaaaaaaaaaaaaaaaaaa9876543210';
    const b = '0xdead1234bbbbbbbbbbbbbbbbbbbbbb9876543210';
    expect(getCommonAffixLengths(a, b)).toEqual({
      prefixLength: 10, // 0xdead1234
      suffixLength: 10, // 9876543210
    });
  });

  it('is case-insensitive', () => {
    const a = '0xDEAD1234aaaaaaaaaaaaaaaaaaaaaa9876543210';
    const b = '0xdead1234bbbbbbbbbbbbbbbbbbbbbb9876543210';
    expect(getCommonAffixLengths(a, b)).toEqual({
      prefixLength: 10,
      suffixLength: 10,
    });
  });

  it('does not overlap prefix and suffix for nearly-identical strings', () => {
    const a = '0xaaaaaab';
    const b = '0xaaaaaac';
    const {prefixLength, suffixLength} = getCommonAffixLengths(a, b);
    expect(prefixLength + suffixLength).toBeLessThanOrEqual(a.length);
  });

  it('returns zeros for non-string input', () => {
    expect(getCommonAffixLengths(null, '0xabc')).toEqual({
      prefixLength: 0,
      suffixLength: 0,
    });
  });
});

describe('an address written in another way', () => {
  const REAL = '0x52908400098527886E0F7030069857D2E4169EE7';
  const FAKE = '0x5290999999999999999999999999999999169ee7';
  const ICAP = 'XE1222Q908LN1QBBU6XUQSO1OHWJIOS46OO'; // of another account
  const find = (inputAddress, sent) =>
    findLookalikeAddress({
      inputAddress,
      chain_name: 'ethereum',
      sentHistory: {evm: sent},
    });

  it('is compared with and without 0x', () => {
    expect(find(FAKE.slice(2), [REAL.toLowerCase()])).toBe(REAL.toLowerCase());
    // An entry of an older version, kept as it was typed.
    expect(find(FAKE, [REAL.slice(2).toLowerCase()])).toBe(REAL.toLowerCase());
    // The same address is no look-alike of itself.
    expect(find(REAL.slice(2), [REAL.toLowerCase()])).toBeNull();
    expect(find(REAL, [REAL.slice(2).toLowerCase()])).toBeNull();
  });

  it('is shown and compared in the usual form, also from ICAP', () => {
    const usual = toUsualEvmAddress(ICAP);
    expect(usual).toMatch(/^0x[0-9a-fA-F]{40}$/);
    expect(find(ICAP, [usual.toLowerCase()])).toBeNull();
    const lookalike = `${usual.slice(0, 6)}${'0'.repeat(30)}${usual.slice(-6)}`;
    expect(find(ICAP, [lookalike.toLowerCase()])).toBe(lookalike.toLowerCase());
    expect(toUsualEvmAddress(' vitalik.eth ')).toBe('vitalik.eth');
  });
});

describe('findLookalikeAddress', () => {
  const sentHistory = {evm: [TRUSTED.toLowerCase()]};

  it('flags a lookalike of a previously-sent EVM address', () => {
    expect(
      findLookalikeAddress({
        inputAddress: LOOKALIKE,
        chain_name: 'ethereum',
        sentHistory,
        addressBook: [],
      }),
    ).toBe(TRUSTED.toLowerCase());
  });

  it('returns null for the identical address', () => {
    expect(
      findLookalikeAddress({
        inputAddress: TRUSTED,
        chain_name: 'ethereum',
        sentHistory,
        addressBook: [],
      }),
    ).toBeNull();
  });

  it('returns null when the prefix differs', () => {
    expect(
      findLookalikeAddress({
        inputAddress: DIFFERENT_PREFIX,
        chain_name: 'ethereum',
        sentHistory,
        addressBook: [],
      }),
    ).toBeNull();
  });

  it('returns null when the suffix differs', () => {
    expect(
      findLookalikeAddress({
        inputAddress: DIFFERENT_SUFFIX,
        chain_name: 'ethereum',
        sentHistory,
        addressBook: [],
      }),
    ).toBeNull();
  });

  it('compares across different EVM chains (history on one chain, send on another)', () => {
    expect(
      findLookalikeAddress({
        inputAddress: LOOKALIKE,
        chain_name: 'polygon',
        sentHistory,
        addressBook: [],
      }),
    ).toBe(TRUSTED.toLowerCase());
  });

  it('is case-insensitive on the input address', () => {
    expect(
      findLookalikeAddress({
        inputAddress: LOOKALIKE.toUpperCase(),
        chain_name: 'ethereum',
        sentHistory,
        addressBook: [],
      }),
    ).toBe(TRUSTED.toLowerCase());
  });

  describe('on a chain whose addresses depend on upper and lower case', () => {
    const TRUSTED_TRON = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
    const find = (inputAddress, sources) =>
      findLookalikeAddress({inputAddress, chain_name: 'tron', ...sources});

    it('flags a lookalike of a past receiver or a contact', () => {
      const lookalike = 'TQn9Y2mB7xPvRz4kHd8uTfJw3NaGKcbLSE';
      expect(find(lookalike, {sentHistory: {tron: [TRUSTED_TRON]}})).toBe(
        TRUSTED_TRON,
      );
      expect(
        find(lookalike, {
          addressBook: [{address: TRUSTED_TRON, chain_name: 'tron'}],
        }),
      ).toBe(TRUSTED_TRON);
    });

    it('flags the same first 3 and last 4 characters', () => {
      const sentHistory = {tron: [TRUSTED_TRON]};
      expect(find('TQnxP2mB7xPvRz4kHd8uTfJw3NaGt7bLSE', {sentHistory})).toBe(
        TRUSTED_TRON,
      );
      expect(
        find('TQmxP2mB7xPvRz4kHd8uTfJw3NaGt7bLSE', {sentHistory}),
      ).toBeNull();
      expect(
        find('TQnxP2mB7xPvRz4kHd8uTfJw3NaGt7cLSE', {sentHistory}),
      ).toBeNull();
    });

    it('does not flag the same address, or one that differs in case only', () => {
      const sentHistory = {tron: [TRUSTED_TRON]};
      expect(find(TRUSTED_TRON, {sentHistory})).toBeNull();
      expect(find(TRUSTED_TRON.toLowerCase(), {sentHistory})).toBeNull();
    });
  });

  describe('on a chain that writes one address in several ways', () => {
    const find = (chain_name, inputAddress, sent) =>
      findLookalikeAddress({
        inputAddress,
        chain_name,
        sentHistory: {[chain_name]: [sent]},
      });
    const BCH = 'qpm2qsznhks23z7629mms6s4cwef74vcwvy22gdx6a';
    const BCH_FAKE = 'qpm2qszzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz2gdx6a';
    const BTC = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
    const BTC_FAKE = 'bc1qw5zzzzzzzzzzzzzzzzzzzzzzzzzzzzzv8f3t4';

    it('flags a lookalike in another form', () => {
      expect(find('bitcoin_cash', `bitcoincash:${BCH_FAKE}`, BCH)).toBe(BCH);
      expect(find('bitcoin_cash', BCH_FAKE, `bitcoincash:${BCH}`)).toBe(BCH);
      expect(find('bitcoin', BTC_FAKE.toUpperCase(), BTC)).toBe(BTC);
      expect(find('hedera', LOOKALIKE.toLowerCase(), TRUSTED)).toBe(
        TRUSTED.toLowerCase(),
      );
    });

    it('flags a lookalike of an address paid from another kind of Bitcoin', () => {
      expect(
        findLookalikeAddress({
          inputAddress: BTC_FAKE,
          chain_name: 'bitcoin',
          // Kept under its own name by older versions.
          sentHistory: {bitcoin: [], bitcoin_taproot: [BTC]},
        }),
      ).toBe(BTC);
    });

    it('shows a Stellar address the way it is written', () => {
      const XLM = 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7';
      const fake = `GAAZI4${'A'.repeat(44)}OCCWN7`;
      expect(find('stellar', fake, XLM)).toBe(XLM);
    });

    it('does not flag the same address in another form', () => {
      expect(find('bitcoin_cash', `bitcoincash:${BCH}`, BCH)).toBeNull();
      expect(find('bitcoin', BTC.toUpperCase(), BTC)).toBeNull();
      const account = '0x1234aabb11111111111111111111111111123456';
      const inCapitals = `0x${account.slice(2).toUpperCase()}`;
      expect(find('hedera', inCapitals, account)).toBeNull();
    });
  });

  it('flags a lookalike of an EVM Address Book contact', () => {
    expect(
      findLookalikeAddress({
        inputAddress: LOOKALIKE,
        chain_name: 'ethereum',
        sentHistory: {},
        addressBook: [{address: TRUSTED, chain_name: 'binance_smart_chain'}],
      }),
    ).toBe(TRUSTED);
  });

  it('ignores Address Book contacts on non-EVM chains', () => {
    expect(
      findLookalikeAddress({
        inputAddress: LOOKALIKE,
        chain_name: 'ethereum',
        sentHistory: {},
        addressBook: [{address: TRUSTED, chain_name: 'solana'}],
      }),
    ).toBeNull();
  });
});
