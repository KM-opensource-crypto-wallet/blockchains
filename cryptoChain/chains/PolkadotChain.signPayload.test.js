/**
 * WalletConnect polkadot_signTransaction with the real Polkadot metadata:
 * what is signed is the one call the review shows, with this chain's own
 * signed extensions. A `method` that is more or less than one call (a tip,
 * or a whole payload for another network, behind it) is refused, and the
 * site's own list of signed extensions is never used.
 *
 * Runner: repo jest.config.js (RN preset). The connection is a test double;
 * its registry is real.
 */
import {Metadata, TypeRegistry} from '@polkadot/types';
import polkadotMetadata from '@polkadot/types-support/metadata/static-polkadot';
import {compactToU8a, hexToU8a, u8aConcat, u8aToHex} from '@polkadot/util';
import {
  blake2AsU8a,
  encodeAddress,
  signatureVerify,
} from '@polkadot/util-crypto';
import {Keyring} from '@polkadot/keyring';
import {ApiPromise} from '@polkadot/api';
import {PolkadotChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/PolkadotChain';
import {reviewPolkadotTransaction} from 'dok-wallet-blockchain-networks/helper/polkadotTxReview';

jest.mock('@polkadot/api', () => ({
  ApiPromise: {create: jest.fn()},
  WsProvider: jest.fn(),
}));
jest.mock(
  'dok-wallet-blockchain-networks/rpcUrls/polkadotHttpProvider',
  () => ({PolkadotHttpProvider: jest.fn()}),
);
jest.mock('dok-wallet-blockchain-networks/rpcUrls/rpcUrls', () => ({
  getPremiumRPCUrl: () => 'https://premium.test',
  getFreeRPCUrl: () => ['https://free.test'],
  getRPCUrl: () => 'https://premium.test',
}));
jest.mock('dok-wallet-blockchain-networks/service/PolkadotScan', () => ({
  PolkadotScan: {},
}));

const GENESIS =
  '0x91b171bb158e2d3848fa23a9f1c25182fb8e20313b2c1eb49219da7a70ce90c3';
const PRIVATE_KEY = '07'.repeat(32);
const signer = new Keyring({ss58Format: 0}).addFromSeed(
  hexToU8a(`0x${PRIVATE_KEY}`),
);
const RECEIVER = new Uint8Array(32).fill(9);
const RECEIVER_ADDRESS = encodeAddress(RECEIVER, 0);
const CANNOT_READ = /could not read this transaction exactly/;

const registry = new TypeRegistry();
registry.setMetadata(new Metadata(registry, polkadotMetadata));
registry.setChainProperties(
  registry.createType('ChainProperties', {
    ss58Format: 0,
    tokenDecimals: [10],
    tokenSymbol: ['DOT'],
  }),
);
const chainExtensions = [...registry.signedExtensions];

// balances.transferKeepAlive(RECEIVER, 0.0001 DOT)
const METHOD = u8aToHex(
  u8aConcat([5, 3], [0], RECEIVER, compactToU8a(1000000n)),
);
const payloadOf = overrides => ({
  address: signer.address,
  method: METHOD,
  nonce: '0x00000000',
  tip: '0x00',
  era: '0x00',
  specVersion: '0x000003e8',
  transactionVersion: '0x0000001a',
  genesisHash: GENESIS,
  blockHash: GENESIS,
  signedExtensions: chainExtensions,
  version: 4,
  ...overrides,
});
// The bytes the chain checks a signature against.
const signedBytes = overrides => {
  const bytes = registry
    .createType('ExtrinsicPayload', payloadOf(overrides), {version: 4})
    .toU8a({method: true});
  return bytes.length > 256 ? blake2AsU8a(bytes) : bytes;
};
const sign = overrides =>
  PolkadotChain().sendRawTransaction({
    signTypeData: {transactionPayload: payloadOf(overrides)},
    privateKey: PRIVATE_KEY,
  });
const reviewOf = async overrides => {
  const signTypeData = {transactionPayload: payloadOf(overrides)};
  return reviewPolkadotTransaction(
    signTypeData,
    await PolkadotChain().describeWalletConnectCall({signTypeData}),
  );
};

describe('Polkadot WalletConnect payload', () => {
  beforeAll(() => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    ApiPromise.create.mockResolvedValue({
      registry,
      genesisHash: registry.createType('Hash', GENESIS),
      disconnect: async () => {},
      tx: call => ({
        // The node prices this call, for this account.
        paymentInfo: async address => ({
          partialFee: registry.createType(
            'Balance',
            call.toHex() === METHOD && address === signer.address
              ? 159154905
              : 1,
          ),
        }),
      }),
    });
  });
  afterAll(() => console.error.mockRestore());

  // A call of the real chain, by the codec.
  const callOf = (section, method, ...args) => {
    const pallet = registry.metadata.pallets.find(
      ({name}) => name.toString().toLowerCase() === section,
    );
    const variant = registry.lookup
      .getSiType(pallet.calls.unwrap().type)
      .def.asVariant.variants.find(({name}) => name.toString() === method);
    return registry.createType('Call', {
      callIndex: new Uint8Array([
        pallet.index.toNumber(),
        variant.index.toNumber(),
      ]),
      args,
    });
  };

  it('lists the calls inside a batch and signs it', async () => {
    const method = callOf('utility', 'batch_all', [
      registry.createType('Call', METHOD),
      callOf('system', 'remark', '0x6869'),
    ]).toHex();
    const review = await reviewOf({method});
    expect(review.rows).toEqual(
      expect.arrayContaining([
        {label: 'Call', value: 'utility.batchAll'},
        {label: 'calls', value: '2 (see below)'},
        {
          label: 'Call 1: Sends',
          value: `0.0001 DOT to ${RECEIVER_ADDRESS}`,
        },
        {label: 'Call 2: Call', value: 'system.remark'},
        {label: 'Call 2: remark', value: '0x6869'},
      ]),
    );
    expect(review.blocked).toBe(false);
    await expect(sign({method})).resolves.toHaveProperty('signature');
  });

  it('refuses a call that gives another account rights, also inside others', async () => {
    const addProxy = callOf(
      'proxy',
      'add_proxy',
      {Id: RECEIVER_ADDRESS},
      'Any',
      0,
    );
    for (const call of [
      addProxy,
      callOf('utility', 'batch', [addProxy]),
      callOf('proxy', 'proxy', {Id: signer.address}, null, addProxy),
      callOf('multisig', 'as_multi_threshold_1', [RECEIVER_ADDRESS], addProxy),
    ]) {
      const method = call.toHex();
      const review = await reviewOf({method});
      expect(review.blocked).toBe(true);
      expect(review.reasons.join(' ')).toMatch(
        /rights over (your|the) Polkadot/,
      );
      expect(review.rows.map(item => item.value)).toContain(RECEIVER_ADDRESS);
      await expect(sign({method})).rejects.toThrow(
        /rights over (your|the) Polkadot/,
      );
      await expect(
        PolkadotChain().estimateWalletConnectFee({
          signTypeData: {transactionPayload: payloadOf({method})},
          account: signer.address,
        }),
      ).resolves.toBeNull();
    }
  });

  it('finds a call that gives rights inside a cross-chain program', async () => {
    const encoded = callOf(
      'proxy',
      'add_proxy',
      {Id: RECEIVER_ADDRESS},
      'Any',
      0,
    ).toHex();
    const weight = {refTime: 1000000000, proofSize: 100000};
    const transact = {
      Transact: {
        originKind: 'SovereignAccount',
        requireWeightAtMost: weight,
        call: {encoded},
      },
    };
    const execute = program =>
      callOf('xcmpallet', 'execute', {V3: program}, weight).toHex();
    for (const method of [
      execute([transact]),
      execute(['ClearError', {SetAppendix: [transact]}]),
    ]) {
      const review = await reviewOf({method});
      expect(review.blocked).toBe(true);
      expect(review.reasons.join(' ')).toMatch(/rights over your Polkadot/);
      await expect(sign({method})).rejects.toThrow(/rights over your Polkadot/);
    }
    // Any other program stays what it was: not checked, and signed.
    const method = execute(['ClearError']);
    const other = await reviewOf({method});
    expect(other.blocked).toBe(false);
    expect(other.level).toBe('danger');
    await expect(sign({method})).resolves.toHaveProperty('signature');
  });

  it('pays the fee in DOT when the site names no other token', async () => {
    const review = await reviewOf({assetId: '0x'});
    expect(review.rows.map(item => item.label)).not.toContain('Fee paid in');
    expect(review.level).toBe('none');
  });

  it('signs the call the review shows', async () => {
    const review = await reviewOf({});
    expect(review.level).toBe('none');
    expect(review.rows).toContainEqual({
      label: 'Sends',
      value: `0.0001 DOT to ${RECEIVER_ADDRESS}`,
    });
    const {signature} = await sign({});
    expect(
      signatureVerify(signedBytes({}), signature, signer.address).isValid,
    ).toBe(true);
  });

  // With no extensions of its own the payload would be just `method`: the
  // site puts a whole payload there, with a tip of 9,999 DOT.
  const withHiddenTip = {
    method: u8aToHex(
      registry
        .createType(
          'ExtrinsicPayload',
          payloadOf({tip: `0x${(9999n * 10n ** 10n).toString(16)}`}),
          {version: 4},
        )
        .toU8a({method: true}),
    ),
    signedExtensions: [],
  };
  it.each([
    ['a whole payload behind the call', withHiddenTip],
    [
      'bytes behind the call',
      {method: `${METHOD}00000b112233`, signedExtensions: chainExtensions},
    ],
    ['a call that is cut off', {method: METHOD.slice(0, -2)}],
    ['bytes that are no call', {method: '0xffff00'}],
    ['a call that is not hex', {method: 'transfer'}],
  ])('shows as blocked and does not sign %s', async (_, overrides) => {
    const review = await reviewOf(overrides);
    expect(review.level).toBe('danger');
    expect(review.blocked).toBe(true);
    expect(review.rows.map(row => row.label)).not.toContain('Sends');
    await expect(sign(overrides)).rejects.toThrow(CANNOT_READ);
  });

  // The codec finds 9,999 DOT in each of these; the screen would show none.
  const TIP = `0x${(9999n * 10n ** 10n).toString(16)}`;
  it.each([
    ['an object', {_hex: TIP}],
    ['an object with any key', {anything: 99990000000000}],
    ['a list', [TIP]],
    ['a text that is no number', '99.5'],
    ['a negative number', -1],
  ])('blocks and does not sign a tip given as %s', async (_, tip) => {
    const review = await reviewOf({tip});
    expect(review.blocked).toBe(true);
    expect(review.reasons.join(' ')).toMatch(/tip/);
    await expect(sign({tip})).rejects.toThrow(CANNOT_READ);
  });

  it.each([
    ['hex', TIP, '9999 DOT'],
    ['decimal text', '10000000000', '1 DOT'],
    ['a number', 10000000000, '1 DOT'],
    ['nothing', undefined, undefined],
    ['null', null, undefined],
    ['an empty hex', '0x', undefined],
  ])('signs the tip it shows, given as %s', async (_, tip, shown) => {
    const review = await reviewOf({tip});
    expect(review.blocked).toBe(false);
    expect(review.rows.find(row => row.label === 'Tip')?.value).toBe(shown);
    const {signature} = await sign({tip});
    expect(
      signatureVerify(signedBytes({tip: tip ?? 0}), signature, signer.address)
        .isValid,
    ).toBe(true);
  });

  it.each([
    ['one that never ends', '0x00', 'No end: the site can send it at any time'],
    // Period 64, phase 5.
    ['one with an end', '0x5500', '64 blocks after it was made'],
  ])('shows how long the payload can be sent: %s', async (_, era, shown) => {
    const review = await reviewOf({era, nonce: '0x0000002a'});
    expect(review.rows).toContainEqual({
      label: 'Nonce',
      value: '42',
      isDetail: true,
    });
    expect(review.rows).toContainEqual({
      label: 'Valid until',
      value: shown,
      isDetail: true,
    });
  });

  describe('estimateWalletConnectFee', () => {
    const feeOf = overrides =>
      PolkadotChain().estimateWalletConnectFee({
        signTypeData: {transactionPayload: payloadOf(overrides)},
        account: signer.address,
      });

    it("gives the network's fee and the tip", async () => {
      await expect(feeOf({})).resolves.toEqual({feeUnits: '159154905'});
      await expect(feeOf({tip: '10000000000'})).resolves.toEqual({
        feeUnits: '10159154905',
      });
    });

    it('gives none for a payload it does not sign, or a fee in another token', async () => {
      await expect(feeOf({method: '0xffff00'})).resolves.toBeNull();
      await expect(feeOf({tip: '99.5'})).resolves.toBeNull();
      await expect(
        feeOf({genesisHash: `0x${'ab'.repeat(32)}`}),
      ).resolves.toBeNull();
      await expect(feeOf({assetId: '0x01'})).resolves.toBeNull();
    });
  });

  it("signs with the chain's extensions, whatever list the site sends", async () => {
    for (const signedExtensions of [[], ['CheckNonce'], ['Nope'], undefined]) {
      const {signature} = await sign({signedExtensions});
      expect(
        signatureVerify(signedBytes({}), signature, signer.address).isValid,
      ).toBe(true);
      expect(registry.signedExtensions).toEqual(chainExtensions);
    }
  });
});
