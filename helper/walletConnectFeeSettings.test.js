/**
 * What the Advanced sheet of a WalletConnect transaction offers and sends:
 * presets, the user's gwei / nonce / gas limit input turned into checked fee
 * overrides, the resulting max fee, and a readable error.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectFeeSettings.test.js
 */
import {
  buildWalletConnectFeePresets,
  checkWalletConnectFeeSettings,
  getWalletConnectFeeFamily,
} from 'dok-wallet-blockchain-networks/helper/walletConnectFeeSettings';
import {buildEvmWalletConnectTx} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const GWEI = 1000000000n;
const tx = extra =>
  buildEvmWalletConnectTx(
    {from: FROM, to: TO, data: '0x', value: '0x1', ...extra},
    {chainId: 'eip155:1'},
  );
const DEFAULTS_1559 = {
  gasLimit: '21000',
  gasPrice: (20n * GWEI).toString(),
  maxFeePerGas: (30n * GWEI).toString(),
  maxPriorityFeePerGas: (2n * GWEI).toString(),
  nonce: '4',
};
const DEFAULTS_LEGACY = {
  gasLimit: '21000',
  gasPrice: (3n * GWEI).toString(),
  maxFeePerGas: null,
  maxPriorityFeePerGas: null,
  nonce: '4',
};
const settings = extra => ({
  feesType: 'recommended',
  maxFee: '',
  priorityFee: '',
  nonce: '',
  gasLimit: '',
  ...extra,
});

describe('getWalletConnectFeeFamily', () => {
  it("follows the tx, else the network's fees", () => {
    expect(
      getWalletConnectFeeFamily(tx({gasPrice: '0x1'}), DEFAULTS_1559),
    ).toBe('legacy');
    expect(getWalletConnectFeeFamily(tx({type: '0x2'}), DEFAULTS_LEGACY)).toBe(
      'eip1559',
    );
    expect(getWalletConnectFeeFamily(tx(), DEFAULTS_1559)).toBe('eip1559');
    expect(getWalletConnectFeeFamily(tx(), DEFAULTS_LEGACY)).toBe('legacy');
    expect(getWalletConnectFeeFamily(tx(), null)).toBe('legacy');
  });
});

describe('buildWalletConnectFeePresets', () => {
  it('offers the site fee and the network fee, in gwei', () => {
    expect(
      buildWalletConnectFeePresets({
        tx: tx({gasPrice: '0x' + (5n * GWEI).toString(16)}),
        defaults: DEFAULTS_LEGACY,
      }),
    ).toEqual([
      {title: 'Site', gasPrice: '5'},
      {title: 'Recommended', gasPrice: '3'},
    ]);
  });

  it('uses the higher of gas price and max fee for Recommended, like Transfer', () => {
    expect(
      buildWalletConnectFeePresets({tx: tx(), defaults: DEFAULTS_1559}),
    ).toEqual([{title: 'Recommended', gasPrice: '30'}]);
  });

  it('offers nothing it does not know', () => {
    expect(buildWalletConnectFeePresets({tx: tx(), defaults: null})).toEqual(
      [],
    );
  });
});

describe('checkWalletConnectFeeSettings', () => {
  it('changes nothing until the user does', () => {
    expect(
      checkWalletConnectFeeSettings({
        tx: tx({gasPrice: '0x1', gas: '0x5208'}),
        defaults: DEFAULTS_LEGACY,
        settings: settings({feesType: 'site'}),
      }),
    ).toMatchObject({overrides: {}, changed: false, error: null});
    // No site fee: Recommended is what the wallet sets when signing anyway.
    expect(
      checkWalletConnectFeeSettings({
        tx: tx(),
        defaults: DEFAULTS_1559,
        settings: settings(),
      }),
    ).toMatchObject({overrides: {}, changed: false, error: null});
  });

  it('sends a custom gas price for a legacy tx, with its max fee', () => {
    const result = checkWalletConnectFeeSettings({
      tx: tx({gasPrice: '0x1', gas: '0x5208'}),
      defaults: DEFAULTS_LEGACY,
      settings: settings({feesType: 'custom', maxFee: '4.5'}),
    });
    expect(result.overrides).toEqual({gasPrice: '0x10c388d00'});
    expect(result.changed).toBe(true);
    expect(result.maxFeeWei).toBe(21000n * 4500000000n);
  });

  it('sends max and priority fees for a tx without a fee on an EIP-1559 chain', () => {
    const result = checkWalletConnectFeeSettings({
      tx: tx(),
      defaults: DEFAULTS_1559,
      settings: settings({feesType: 'custom', maxFee: '40', priorityFee: '3'}),
    });
    expect(result.overrides).toEqual({
      maxFeePerGas: '0x' + (40n * GWEI).toString(16),
      maxPriorityFeePerGas: '0x' + (3n * GWEI).toString(16),
    });
    // No gas limit from the site: the node's estimate.
    expect(result.maxFeeWei).toBe(21000n * 40n * GWEI);
  });

  it('moves a site fee to the network fee under Recommended', () => {
    const result = checkWalletConnectFeeSettings({
      tx: tx({maxFeePerGas: '0x' + (90n * GWEI).toString(16)}),
      defaults: DEFAULTS_1559,
      settings: settings(),
    });
    expect(result.overrides).toEqual({
      maxFeePerGas: '0x' + (30n * GWEI).toString(16),
      maxPriorityFeePerGas: '0x' + (2n * GWEI).toString(16),
    });
  });

  it('sends the nonce and gas limit the user typed', () => {
    const result = checkWalletConnectFeeSettings({
      tx: tx({gasPrice: '0x1'}),
      defaults: DEFAULTS_LEGACY,
      settings: settings({feesType: 'site', nonce: '9', gasLimit: '60000'}),
    });
    expect(result.overrides).toEqual({gasLimit: '0xea60', nonce: '0x9'});
    expect(result.maxFeeWei).toBe(60000n);
  });

  it.each([
    [{feesType: 'custom', maxFee: ''}, 'Enter a gas price'],
    [{feesType: 'custom', maxFee: '0.0000000001'}, 'Gas price is not valid'],
    [
      {feesType: 'site', gasLimit: '20000'},
      'Gas limit must be between 21,000 and 30,000,000',
    ],
    [{feesType: 'site', nonce: '1.5'}, 'Nonce is not valid'],
  ])('explains %j', (input, message) => {
    expect(
      checkWalletConnectFeeSettings({
        tx: tx({gasPrice: '0x1'}),
        defaults: DEFAULTS_LEGACY,
        settings: settings(input),
      }),
    ).toMatchObject({overrides: null, error: message});
  });

  it('refuses a priority fee above the max fee', () => {
    expect(
      checkWalletConnectFeeSettings({
        tx: tx(),
        defaults: DEFAULTS_1559,
        settings: settings({feesType: 'custom', maxFee: '2', priorityFee: '3'}),
      }),
    ).toMatchObject({
      overrides: null,
      error: 'Priority fee cannot be higher than max fee',
    });
  });

  it('marks a custom price far above the network fee', () => {
    const check = maxFee =>
      checkWalletConnectFeeSettings({
        tx: tx({gasPrice: '0x1'}),
        defaults: DEFAULTS_LEGACY,
        settings: settings({feesType: 'custom', maxFee}),
      }).high;
    expect(check('30')).toBe(true);
    expect(check('5')).toBe(false);
  });
});
