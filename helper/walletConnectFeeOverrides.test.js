/**
 * Fee and nonce settings the user changes on a dApp's EVM transaction
 * (Advanced). Only the fee fields and the nonce may change; everything the
 * dApp asked for is kept byte for byte.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/walletConnectFeeOverrides.test.js
 */
import {
  applyWalletConnectFeeOverrides,
  validateWalletConnectFeeOverrides,
} from 'dok-wallet-blockchain-networks/helper/walletConnectFeeOverrides';
import {
  buildEvmWalletConnectTx,
  EvmWalletConnectTxError,
} from 'dok-wallet-blockchain-networks/helper/evmTxReview';

const FROM = '0x2222222222222222222222222222222222222222';
const TO = '0x1111111111111111111111111111111111111111';
const tx = extra =>
  buildEvmWalletConnectTx(
    {from: FROM, to: TO, data: '0x095ea7b3', value: '0x5', ...extra},
    {chainId: 'eip155:1'},
  );
const refused = (overrides, onTx, field) => {
  let error;
  try {
    validateWalletConnectFeeOverrides(overrides, onTx);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(EvmWalletConnectTxError);
  expect(error.code).toBe(-32602);
  if (field) {
    expect(error.field).toBe(field);
    expect(error.message).toContain(field);
  }
};

describe('validateWalletConnectFeeOverrides', () => {
  it('accepts a gas price, gas limit and nonce for a legacy tx', () => {
    expect(
      validateWalletConnectFeeOverrides(
        {gasPrice: '3000000000', gasLimit: 60000, nonce: '0x7'},
        tx({gasPrice: '0x1'}),
      ),
    ).toEqual({gasPrice: '0xb2d05e00', gasLimit: '0xea60', nonce: '0x7'});
  });

  it('accepts EIP-1559 fees for a type-2 tx', () => {
    expect(
      validateWalletConnectFeeOverrides(
        {maxFeePerGas: '30000000000', maxPriorityFeePerGas: '0x3b9aca00'},
        tx({maxFeePerGas: '0x1', type: '0x2'}),
      ),
    ).toEqual({
      maxFeePerGas: '0x6fc23ac00',
      maxPriorityFeePerGas: '0x3b9aca00',
    });
  });

  it('accepts either family when the site set no fee, but not both', () => {
    expect(validateWalletConnectFeeOverrides({gasPrice: '1'}, tx())).toEqual({
      gasPrice: '0x1',
    });
    expect(
      validateWalletConnectFeeOverrides({maxFeePerGas: '2'}, tx()),
    ).toEqual({maxFeePerGas: '0x2'});
    refused({gasPrice: '1', maxFeePerGas: '2'}, tx());
  });

  it('refuses any key but the fee fields and the nonce', () => {
    refused({to: TO}, tx(), 'to');
    refused({value: '0x0'}, tx(), 'value');
    refused({data: '0x'}, tx(), 'data');
  });

  it('refuses negative, fractional and non-numeric values', () => {
    refused({gasPrice: '-1'}, tx(), 'gasPrice');
    refused({gasPrice: -1}, tx(), 'gasPrice');
    refused({gasPrice: 1.5}, tx(), 'gasPrice');
    refused({gasPrice: '1.5'}, tx(), 'gasPrice');
    refused({gasPrice: '1e9'}, tx(), 'gasPrice');
    refused({nonce: 'abc'}, tx(), 'nonce');
    refused({nonce: 2 ** 60}, tx(), 'nonce');
  });

  it('refuses the other fee family', () => {
    refused({maxFeePerGas: '2'}, tx({gasPrice: '0x1'}), 'maxFeePerGas');
    refused({maxFeePerGas: '2'}, tx({type: '0x0'}), 'maxFeePerGas');
    refused({gasPrice: '2'}, tx({maxFeePerGas: '0x5'}), 'gasPrice');
    refused({gasPrice: '2'}, tx({type: '0x2'}), 'gasPrice');
  });

  it('refuses a priority fee above the max fee', () => {
    refused(
      {maxFeePerGas: '10', maxPriorityFeePerGas: '11'},
      tx(),
      'maxPriorityFeePerGas',
    );
    // Against the site's max fee when only the tip changes.
    refused(
      {maxPriorityFeePerGas: '0x6'},
      tx({maxFeePerGas: '0x5'}),
      'maxPriorityFeePerGas',
    );
  });

  it('keeps the gas limit between 21000 and 30000000', () => {
    refused({gasLimit: 20999}, tx(), 'gasLimit');
    refused({gasLimit: '30000001'}, tx(), 'gasLimit');
    expect(validateWalletConnectFeeOverrides({gasLimit: 21000}, tx())).toEqual({
      gasLimit: '0x5208',
    });
  });

  it('keeps the nonce at most 2^64 - 2', () => {
    expect(
      validateWalletConnectFeeOverrides(
        {nonce: (2n ** 64n - 2n).toString()},
        tx(),
      ),
    ).toEqual({nonce: '0xfffffffffffffffe'});
    refused({nonce: (2n ** 64n - 1n).toString()}, tx(), 'nonce');
  });

  it('refuses settings for a batch', () => {
    refused({gasPrice: '1'}, {from: FROM, chainId: 1, calls: []});
  });

  it('refuses settings that are not an object', () => {
    refused('gasPrice=1', tx());
    refused([1], tx());
  });
});

describe('applyWalletConnectFeeOverrides', () => {
  it('changes only the fee fields and the nonce', () => {
    const site = tx({gasPrice: '0x1', gas: '0x5208', nonce: '0x1'});
    const applied = applyWalletConnectFeeOverrides(site, {
      gasPrice: '0x2',
      gasLimit: '0xea60',
      nonce: '0x3',
    });
    expect(applied).toEqual({
      ...site,
      gasPrice: '0x2',
      gasLimit: '0xea60',
      nonce: '0x3',
    });
    for (const key of ['from', 'to', 'data', 'value', 'chainId']) {
      expect(applied[key]).toBe(site[key]);
    }
    // The site's object is not changed.
    expect(site.gasPrice).toBe('0x1');
  });
});
