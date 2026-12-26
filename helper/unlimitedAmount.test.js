/**
 * An approval counts as unlimited from 2^128 on, and when its field is filled
 * to the largest number: UNI and COMP keep an approval of 2^96 - 1 for ever.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/unlimitedAmount.test.js
 */
import {AbiCoder, Interface} from 'ethers';
import {isUnlimitedAmount} from 'dok-wallet-blockchain-networks/helper/unlimitedAmount';
import {reviewEvmWalletConnectTx} from 'dok-wallet-blockchain-networks/helper/evmTxReview';
import {reviewEvmTypedData} from 'dok-wallet-blockchain-networks/helper/evmTypedDataReview';
import {reviewTronTransaction} from 'dok-wallet-blockchain-networks/helper/tronTxReview';
import {describeApprovalAmount} from 'dok-wallet-blockchain-networks/helper/walletConnectApprovalEdit';
import erc20Abi from 'dok-wallet-blockchain-networks/abis/erc20.json';

const FROM = '0x2222222222222222222222222222222222222222';
const TOKEN = '0x1111111111111111111111111111111111111111';
const SPENDER = '0x3333333333333333333333333333333333333333';
const full = bits => 2n ** BigInt(bits) - 1n;
const row = (review, label) => review.rows.find(r => r.label === label)?.value;

describe('isUnlimitedAmount', () => {
  it.each([64, 96, 112, 128, 160, 255, 256])(
    'is true for the largest number of %s bits',
    bits => {
      expect(isUnlimitedAmount(full(bits))).toBe(true);
    },
  );

  it('is true from 2^128 on', () => {
    expect(isUnlimitedAmount(2n ** 128n)).toBe(true);
    expect(isUnlimitedAmount(2n ** 200n + 5n)).toBe(true);
  });

  it.each([
    ['nothing', 0n],
    ['one unit', 1n],
    ['a small number that is all ones', full(32)],
    ['the number before a full field', full(96) - 1n],
    ['the number after a full field', full(96) + 1n],
    ['a billion tokens with 18 decimals', 10n ** 27n],
  ])('is false for %s', (_, amount) => {
    expect(isUnlimitedAmount(amount)).toBe(false);
  });
});

describe('an approval of 2^96 - 1', () => {
  it('is unlimited in a transaction', () => {
    const data = new Interface(erc20Abi).encodeFunctionData('approve', [
      SPENDER,
      full(96),
    ]);
    const review = reviewEvmWalletConnectTx(
      {from: FROM, to: TOKEN, data},
      {chainId: 'eip155:1', knownTokens: [TOKEN]},
    );
    expect(review.risk.level).toBe('danger');
    expect(review.risk.reasons.join(' ')).toMatch(/unlimited/i);
  });

  it('is unlimited in a signature', () => {
    const review = reviewEvmTypedData(
      {
        types: {
          EIP712Domain: [{name: 'verifyingContract', type: 'address'}],
          Permit: [
            {name: 'owner', type: 'address'},
            {name: 'spender', type: 'address'},
            {name: 'value', type: 'uint256'},
            {name: 'nonce', type: 'uint256'},
            {name: 'deadline', type: 'uint256'},
          ],
        },
        primaryType: 'Permit',
        domain: {verifyingContract: TOKEN},
        message: {
          owner: FROM,
          spender: SPENDER,
          value: full(96).toString(),
          nonce: 0,
          deadline: 1798761600,
        },
      },
      {chainId: 'eip155:1'},
    );
    expect(row(review, 'Amount')).toBe('Unlimited');
  });

  it('is unlimited on Tron', () => {
    const review = reviewTronTransaction({
      txID: 'ab'.repeat(32),
      raw_data_hex: '00',
      raw_data: {
        contract: [
          {
            type: 'TriggerSmartContract',
            parameter: {
              value: {
                owner_address: `41${FROM.slice(2)}`,
                contract_address: `41${TOKEN.slice(2)}`,
                data: `095ea7b3${AbiCoder.defaultAbiCoder()
                  .encode(['address', 'uint256'], [SPENDER, full(96)])
                  .slice(2)}`,
              },
            },
          },
        ],
      },
    });
    expect(review.level).toBe('danger');
    expect(review.rows.map(({value}) => value)).toContain('Unlimited');
  });

  it('is shown as unlimited beside the Edit button', () => {
    expect(
      describeApprovalAmount(full(96), {symbol: 'UNI', decimals: 18}),
    ).toMatch(/unlimited/i);
  });
});
