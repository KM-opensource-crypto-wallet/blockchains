import {
  computeEvmNetworkFee,
  EVM_FEE_PROBLEMS,
} from 'dok-wallet-blockchain-networks/helper/evmNetworkFee';

const GWEI = 1000000000n;
// maxFeePerGas = 2 x base fee (30 gwei) + tip (2 gwei).
const network = {
  gasPrice: String(30n * GWEI),
  maxFeePerGas: String(62n * GWEI),
  maxPriorityFeePerGas: String(2n * GWEI),
  baseFeePerGas: String(30n * GWEI),
};
const ONE_ETH = 10n ** 18n;
const base = {from: '0x2222', to: '0x1111', data: '0x', value: '0x0'};

describe('computeEvmNetworkFee', () => {
  it('prices a request without fee fields the way the signer fills them in', () => {
    const fee = computeEvmNetworkFee({
      tx: base,
      gasNeeded: '46000',
      ...network,
      balanceWei: String(ONE_ETH),
    });
    // Likely price: base fee 30 + tip 2 gwei; at most the max fee, 62 gwei.
    expect(fee).toEqual({
      gasLimit: '46000',
      gasNeeded: '46000',
      priceWei: String(32n * GWEI),
      maxPriceWei: String(62n * GWEI),
      tipWei: String(2n * GWEI),
      feeWei: String(46000n * 32n * GWEI),
      l1FeeWei: null,
      maxFeeWei: String(46000n * 62n * GWEI),
      valueWei: '0',
      totalWei: String(46000n * 62n * GWEI),
      balanceWei: String(ONE_ETH),
      problem: null,
    });
  });

  it('adds what a rollup charges for the bytes', () => {
    const l1Fee = 7n * GWEI;
    const input = {tx: base, gasNeeded: '46000', ...network};
    const plain = computeEvmNetworkFee({...input, balanceWei: String(ONE_ETH)});
    const fee = computeEvmNetworkFee({
      ...input,
      balanceWei: String(ONE_ETH),
      l1FeeWei: String(l1Fee),
    });
    for (const field of ['feeWei', 'maxFeeWei', 'totalWei']) {
      expect(BigInt(fee[field])).toBe(BigInt(plain[field]) + l1Fee);
    }
    // The gas price stays what the signer sets.
    expect(fee.maxPriceWei).toBe(plain.maxPriceWei);
    const problemWith = balance =>
      computeEvmNetworkFee({
        ...input,
        balanceWei: String(balance),
        l1FeeWei: String(l1Fee),
      }).problem;
    expect(problemWith(BigInt(plain.totalWei))).toBe(EVM_FEE_PROBLEMS.BALANCE);
    expect(problemWith(BigInt(plain.totalWei) + l1Fee)).toBeNull();
  });

  it('uses the site gas price for a legacy request', () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, gasLimit: '0x5208', gasPrice: String(5n * GWEI)},
      gasNeeded: '21000',
      ...network,
      balanceWei: String(ONE_ETH),
    });
    expect(fee.priceWei).toBe(String(5n * GWEI));
    expect(fee.tipWei).toBeNull();
    expect(fee.feeWei).toBe(String(21000n * 5n * GWEI));
    expect(fee.maxFeeWei).toBe(String(21000n * 5n * GWEI));
  });

  it('uses the network gas price for a type 0 request without a price', () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, type: 0},
      gasNeeded: '21000',
      ...network,
      balanceWei: null,
    });
    expect(fee.priceWei).toBe(String(30n * GWEI));
    expect(fee.maxFeeWei).toBe(String(21000n * 30n * GWEI));
  });

  it("adds the site's tip to the base fee when the site gave only a tip", () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, maxPriorityFeePerGas: String(3n * GWEI)},
      gasNeeded: '21000',
      ...network,
      balanceWei: null,
    });
    expect(fee.priceWei).toBe(String(33n * GWEI));
    expect(fee.maxPriceWei).toBe(String(62n * GWEI));
    expect(fee.tipWei).toBe(String(3n * GWEI));
  });

  // Polygon's gas station has another margin in its max fee than ethers.
  it('takes the base fee it is given, never one worked out from the max fee', () => {
    const fee = computeEvmNetworkFee({
      tx: base,
      gasNeeded: '21000',
      ...network,
      maxFeePerGas: String(47n * GWEI),
      balanceWei: null,
    });
    expect(fee.priceWei).toBe(String(32n * GWEI));
    const unknown = computeEvmNetworkFee({
      tx: base,
      gasNeeded: '21000',
      ...network,
      baseFeePerGas: null,
      balanceWei: null,
    });
    expect(unknown.priceWei).toBe(String(62n * GWEI));
  });

  it("caps the likely price at the site's max fee", () => {
    const fee = computeEvmNetworkFee({
      tx: {
        ...base,
        maxFeePerGas: String(31n * GWEI),
        maxPriorityFeePerGas: String(2n * GWEI),
      },
      gasNeeded: '21000',
      ...network,
      balanceWei: null,
    });
    expect(fee.priceWei).toBe(String(31n * GWEI));
  });

  it('flags a balance that cannot cover the value and the max fee', () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, value: '0x' + ONE_ETH.toString(16)},
      gasNeeded: '21000',
      ...network,
      balanceWei: String(ONE_ETH),
    });
    expect(fee.valueWei).toBe(String(ONE_ETH));
    expect(fee.totalWei).toBe(String(ONE_ETH + 21000n * 62n * GWEI));
    expect(fee.problem).toBe(EVM_FEE_PROBLEMS.BALANCE);
  });

  it('flags a site gas limit below what the transaction needs', () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, gasLimit: '21000'},
      gasNeeded: '46000',
      ...network,
      balanceWei: String(ONE_ETH),
    });
    // It runs out of gas: it uses the whole limit and fails.
    expect(fee.gasLimit).toBe('21000');
    expect(fee.feeWei).toBe(String(21000n * 32n * GWEI));
    expect(fee.problem).toBe(EVM_FEE_PROBLEMS.GAS_LIMIT);
  });

  it('charges the estimate, not the whole site limit, when the limit is enough', () => {
    const fee = computeEvmNetworkFee({
      tx: {...base, gasLimit: '100000'},
      gasNeeded: '46000',
      ...network,
      balanceWei: String(ONE_ETH),
    });
    expect(fee.feeWei).toBe(String(46000n * 32n * GWEI));
    expect(fee.maxFeeWei).toBe(String(100000n * 62n * GWEI));
  });

  it('gives no problem when the balance is unknown', () => {
    const fee = computeEvmNetworkFee({
      tx: base,
      gasNeeded: '21000',
      ...network,
      balanceWei: null,
    });
    expect(fee.balanceWei).toBeNull();
    expect(fee.problem).toBeNull();
  });

  it('returns null when no gas limit is known', () => {
    expect(
      computeEvmNetworkFee({
        tx: base,
        gasNeeded: null,
        ...network,
        balanceWei: '1',
      }),
    ).toBeNull();
  });

  it('returns null when no price is known', () => {
    expect(
      computeEvmNetworkFee({
        tx: base,
        gasNeeded: '21000',
        gasPrice: null,
        maxFeePerGas: null,
        maxPriorityFeePerGas: null,
        balanceWei: '1',
      }),
    ).toBeNull();
  });

  it('returns null for numbers it cannot read', () => {
    expect(
      computeEvmNetworkFee({
        tx: {...base, gasLimit: 'lots'},
        gasNeeded: '21000',
        ...network,
        balanceWei: '1',
      }),
    ).toBeNull();
  });
});
