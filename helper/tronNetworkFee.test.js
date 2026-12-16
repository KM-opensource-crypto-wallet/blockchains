/**
 * The TRX a Tron transaction burns, worked out the way the chain charges it
 * (energy shared with the contract's creator, staked energy first, then TRX;
 * bandwidth; a new account's fees), and whether it can be paid.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/tronNetworkFee.test.js
 */
import {
  TRON_FEE_PROBLEMS,
  computeTronNetworkFee,
  tronTxBandwidthBytes,
} from 'dok-wallet-blockchain-networks/helper/tronNetworkFee';

const TRX = 1000000;
// A USDT approve as it was sent on mainnet (USDT: the caller pays 30% of the
// energy, its creator up to 70% from its own staked energy).
const usdtApprove = (overrides = {}) => ({
  type: 'TriggerSmartContract',
  bytes: 345,
  freeBandwidth: 600,
  stakedBandwidth: 0,
  bandwidthPriceSun: 1000,
  energyUsed: 99764,
  stakedEnergy: 0,
  energyPriceSun: 100,
  userPercent: 30,
  creatorEnergy: 0,
  sendsSun: 0,
  balanceSun: 7183500,
  feeLimitSun: 150 * TRX,
  ...overrides,
});

describe('tronTxBandwidthBytes', () => {
  it('counts the data, one signature and what the chain adds', () => {
    // 211 bytes of raw data: the chain charged 345 bandwidth.
    expect(tronTxBandwidthBytes({raw_data_hex: 'ab'.repeat(211)})).toBe(345);
    expect(
      tronTxBandwidthBytes({
        raw_data_hex: 'ab'.repeat(211),
        signature: ['s1', 's2'],
      }),
    ).toBe(412);
  });

  it('gives null without the raw data', () => {
    expect(tronTxBandwidthBytes({raw_data: {}})).toBeNull();
    expect(tronTxBandwidthBytes({raw_data_hex: 'abc'})).toBeNull();
    expect(tronTxBandwidthBytes(null)).toBeNull();
  });
});

describe('computeTronNetworkFee', () => {
  it('refuses the approve that burned the whole balance: 9.9764 TRX needed, 7.1835 held', () => {
    const fee = computeTronNetworkFee(usdtApprove());
    expect(fee.feeSun).toBe(9976400);
    expect(fee.energy).toEqual({
      needed: 99764,
      byContract: 0,
      byStake: 0,
      burned: 99764,
      priceSun: 100,
    });
    expect(fee.bandwidth).toEqual({bytes: 345, burnedSun: 0});
    expect(fee.problem).toBe(TRON_FEE_PROBLEMS.BALANCE);
  });

  it('lets it through with enough TRX', () => {
    const fee = computeTronNetworkFee(usdtApprove({balanceSun: 20 * TRX}));
    expect(fee.feeSun).toBe(9976400);
    expect(fee.totalSun).toBe(9976400);
    expect(fee.problem).toBeNull();
  });

  it('takes the creator share from the creator energy, capped by what it has', () => {
    const shared = computeTronNetworkFee(
      usdtApprove({creatorEnergy: 1000000, balanceSun: 20 * TRX}),
    );
    // 70% of 99,764, rounded down, from the creator.
    expect(shared.energy.byContract).toBe(69834);
    expect(shared.energy.burned).toBe(29930);
    expect(shared.feeSun).toBe(2993000);

    const capped = computeTronNetworkFee(
      usdtApprove({creatorEnergy: 10000, balanceSun: 20 * TRX}),
    );
    expect(capped.energy.byContract).toBe(10000);
    expect(capped.energy.burned).toBe(89764);
  });

  it('uses the staked energy before burning TRX', () => {
    const fee = computeTronNetworkFee(
      usdtApprove({stakedEnergy: 50000, balanceSun: 20 * TRX}),
    );
    expect(fee.energy.byStake).toBe(50000);
    expect(fee.energy.burned).toBe(49764);
    expect(fee.feeSun).toBe(4976400);
  });

  it('refuses a fee limit below the energy the caller covers, staked energy included', () => {
    expect(
      computeTronNetworkFee(
        usdtApprove({feeLimitSun: 5 * TRX, balanceSun: 100 * TRX}),
      ).problem,
    ).toBe(TRON_FEE_PROBLEMS.FEE_LIMIT);
    // The chain caps all the caller's energy by the fee limit, also staked.
    const staked = computeTronNetworkFee(
      usdtApprove({
        feeLimitSun: 5 * TRX,
        stakedEnergy: 200000,
        balanceSun: 100 * TRX,
      }),
    );
    expect(staked.feeSun).toBe(0);
    expect(staked.problem).toBe(TRON_FEE_PROBLEMS.FEE_LIMIT);
  });

  it('burns TRX for the whole transaction when the bandwidth is short', () => {
    const fee = computeTronNetworkFee(
      usdtApprove({
        freeBandwidth: 100,
        stakedBandwidth: 200,
        balanceSun: 20 * TRX,
      }),
    );
    expect(fee.bandwidth).toEqual({bytes: 345, burnedSun: 345000});
    expect(fee.feeSun).toBe(9976400 + 345000);
  });

  it('counts the TRX a call sends', () => {
    const fee = computeTronNetworkFee(
      usdtApprove({sendsSun: 5 * TRX, balanceSun: 14 * TRX}),
    );
    expect(fee.totalSun).toBe(14976400);
    expect(fee.problem).toBe(TRON_FEE_PROBLEMS.BALANCE);
  });

  it('charges a TRX send only bandwidth when the receiver exists', () => {
    const transfer = {
      type: 'TransferContract',
      bytes: 270,
      freeBandwidth: 600,
      stakedBandwidth: 0,
      bandwidthPriceSun: 1000,
      newAccount: false,
      sendsSun: 2 * TRX,
      balanceSun: 3 * TRX,
    };
    expect(computeTronNetworkFee(transfer)).toMatchObject({
      feeSun: 0,
      totalSun: 2 * TRX,
      activationSun: 0,
      problem: null,
    });
    expect(computeTronNetworkFee({...transfer, freeBandwidth: 0}).feeSun).toBe(
      270000,
    );
  });

  it('charges the new-account fees for a receiver not yet on chain', () => {
    const transfer = {
      type: 'TransferContract',
      bytes: 270,
      freeBandwidth: 600,
      stakedBandwidth: 0,
      bandwidthPriceSun: 1000,
      newAccount: true,
      newAccountFeeSun: 1 * TRX,
      createAccountBandwidthFeeSun: 100000,
      sendsSun: 0.5 * TRX,
      balanceSun: 1.5 * TRX,
    };
    // Free bandwidth cannot create an account: 1 TRX + 0.1 TRX.
    const fee = computeTronNetworkFee(transfer);
    expect(fee.activationSun).toBe(1100000);
    expect(fee.feeSun).toBe(1100000);
    expect(fee.problem).toBe(TRON_FEE_PROBLEMS.BALANCE);
    // Staked bandwidth can: only the 1 TRX.
    expect(
      computeTronNetworkFee({...transfer, stakedBandwidth: 500}).activationSun,
    ).toBe(1 * TRX);
  });

  it('gives null when a number it needs is missing', () => {
    expect(
      computeTronNetworkFee(usdtApprove({energyUsed: undefined})),
    ).toBeNull();
    expect(computeTronNetworkFee(usdtApprove({balanceSun: NaN}))).toBeNull();
    expect(
      computeTronNetworkFee({...usdtApprove(), type: 'VoteWitnessContract'}),
    ).toBeNull();
  });
});
