import {ethers} from 'ethers';
import cometContractABI from '../../abis/comet_compound_abi.json';
import {
  compoundProvider,
  cometRewardAddress,
  TOKEN_TO_COMET_ADDRESS,
} from './compoundFinance';

jest.mock('dok-wallet-blockchain-networks/helper', () => ({
  getTokenLogoUrl: () => '',
}));

const USDC = '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48';
const PRIVATE_KEY =
  '0x0123456789012345678901234567890123456789012345678901234567890123';

describe('compoundProvider.claimRewards', () => {
  it('encodes claim(comet, src, shouldAccrue) in the ABI order and keeps the fee options', async () => {
    const from = new ethers.Wallet(PRIVATE_KEY).address;
    const evmProvider = new ethers.JsonRpcProvider('http://127.0.0.1:1', 1, {
      staticNetwork: true,
    });
    const options = {
      type: 2,
      gasLimit: 120000n,
      maxFeePerGas: 30000000000n,
      maxPriorityFeePerGas: 1000000000n,
      nonce: 7,
    };

    const tx = await compoundProvider.claimRewards({
      from,
      contractAddress: USDC,
      privateKey: PRIVATE_KEY,
      evmProvider,
      options,
    });

    expect(tx.to).toBe(cometRewardAddress);
    const decoded = new ethers.Interface(cometContractABI).decodeFunctionData(
      'claim',
      tx.data,
    );
    expect(decoded[0]).toBe(TOKEN_TO_COMET_ADDRESS[USDC]);
    expect(decoded[1]).toBe(from);
    expect(decoded[2]).toBe(true);
    expect(tx.gasLimit).toBe(120000n);
    expect(tx.nonce).toBe(7);
    expect(tx.type).toBe(2);
    expect(tx.maxFeePerGas).toBe(30000000000n);
    expect(tx.maxPriorityFeePerGas).toBe(1000000000n);
  });
});
