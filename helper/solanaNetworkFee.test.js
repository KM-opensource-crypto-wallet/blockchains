import {
  computeSolanaNetworkFee,
  SOLANA_FEE_PROBLEMS,
} from 'dok-wallet-blockchain-networks/helper/solanaNetworkFee';

const WALLET = 'Wallet1111';
const SITE = 'Site2222';

describe('computeSolanaNetworkFee', () => {
  it('adds up the fees the wallet pays and the SOL it sends', () => {
    expect(
      computeSolanaNetworkFee({
        wallet: WALLET,
        balanceLamports: '1000000000',
        transactions: [
          {feePayer: WALLET, feeLamports: '5200', sendsLamports: '1000'},
          {feePayer: WALLET, feeLamports: '5000', sendsLamports: '0'},
        ],
      }),
    ).toEqual({
      feeLamports: '10200',
      sendsLamports: '1000',
      totalLamports: '11200',
      balanceLamports: '1000000000',
      paidBySite: false,
      problem: null,
    });
  });

  it('leaves out fees another account pays', () => {
    const fee = computeSolanaNetworkFee({
      wallet: WALLET,
      balanceLamports: '0',
      transactions: [{feePayer: SITE, feeLamports: '5000', sendsLamports: '0'}],
    });
    expect(fee.feeLamports).toBe('0');
    expect(fee.paidBySite).toBe(true);
    expect(fee.problem).toBeNull();
  });

  it('flags a balance below the fee and the SOL sent', () => {
    const fee = computeSolanaNetworkFee({
      wallet: WALLET,
      balanceLamports: '4000',
      transactions: [
        {feePayer: WALLET, feeLamports: '5000', sendsLamports: '0'},
      ],
    });
    expect(fee.problem).toBe(SOLANA_FEE_PROBLEMS.BALANCE);
  });

  it('gives no problem when the balance is unknown', () => {
    const fee = computeSolanaNetworkFee({
      wallet: WALLET,
      balanceLamports: null,
      transactions: [
        {feePayer: WALLET, feeLamports: '5000', sendsLamports: '0'},
      ],
    });
    expect(fee.balanceLamports).toBeNull();
    expect(fee.problem).toBeNull();
  });

  it('returns null when a fee the wallet pays is unknown, or there is nothing to price', () => {
    expect(
      computeSolanaNetworkFee({
        wallet: WALLET,
        balanceLamports: '1',
        transactions: [
          {feePayer: WALLET, feeLamports: null, sendsLamports: '0'},
        ],
      }),
    ).toBeNull();
    expect(
      computeSolanaNetworkFee({
        wallet: WALLET,
        balanceLamports: '1',
        transactions: [],
      }),
    ).toBeNull();
  });
});
