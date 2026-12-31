/**
 * Lightning can also pay a Bitcoin address. Its library is faked.
 *
 *   npx jest dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinLightningChain.address.test.js
 */
import {
  isLightningAddressValid,
  prepareLightning,
} from 'myWallet/wallet-lightning.service';
import {BitcoinLightningChain} from 'dok-wallet-blockchain-networks/cryptoChain/chains/BitcoinLightningChain';

jest.mock('myWallet/wallet-lightning.service', () => ({
  isLightningAddressValid: jest.fn(async () => true),
  prepareLightning: jest.fn(async () => ({fee: '1'})),
}));

const chain = BitcoinLightningChain(null, 'phrase');

it('takes invoices, Spark addresses and the Bitcoin addresses in use', async () => {
  for (const address of [
    'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
    'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0',
    '1BgGZ9tcN4rm9KBzDn7KprQz87SZ26SAMH',
    'lnbc1pvjluezpp5qqqsyqcyq5rqwzqf',
    'spark1pgss9qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzq',
  ]) {
    await expect(chain.isValidAddress({address})).resolves.toBe(true);
    await expect(
      chain.getEstimateFee({toAddress: address, amount: '1'}),
    ).resolves.toEqual({fee: '1'});
  }
});

it('refuses a SegWit version that is not in use yet', async () => {
  jest.clearAllMocks();
  const address = 'bc1zw508d6qejxtdg4y5r3zarvaryvaxxpcs';
  await expect(chain.isValidAddress({address})).resolves.toBe(false);
  await expect(
    chain.getEstimateFee({toAddress: address, amount: '1'}),
  ).rejects.toThrow(/not a Bitcoin address/);
  expect(isLightningAddressValid).not.toHaveBeenCalled();
  expect(prepareLightning).not.toHaveBeenCalled();
});
