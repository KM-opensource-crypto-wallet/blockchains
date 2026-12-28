/**
 * Aptos WalletConnect transaction review: transfers are summarised, other
 * functions need an acknowledgement, and a function that hands the account
 * to another key (or a function id that is not in the plain form) is refused.
 *
 *   npx jest dok-wallet-blockchain-networks/helper/aptosTxReview.test.js
 */
import {
  getAptosRefusalReason,
  getAptosTxPayload,
  normalizeAptosFunctionId,
  reviewAptosTransaction,
} from 'dok-wallet-blockchain-networks/helper/aptosTxReview';
import {UNKNOWN_TOKEN_REASON} from 'dok-wallet-blockchain-networks/helper/tokenReview';

const TO = '0x' + 'ab'.repeat(32);
const row = (r, label) => r.rows.find(x => x.label === label)?.value;
const sign = payload =>
  reviewAptosTransaction({
    method: 'aptos_signTransaction',
    signTypeData: payload,
  });
const refusalOf = (payload, wallet) =>
  getAptosRefusalReason('aptos_signTransaction', payload, wallet);

describe('normalizeAptosFunctionId', () => {
  it('shortens the address and keeps the names as they are', () => {
    expect(normalizeAptosFunctionId('0x1::coin::transfer')).toBe(
      '0x1::coin::transfer',
    );
    expect(
      normalizeAptosFunctionId(`0x${'0'.repeat(63)}1::Coin::Transfer`),
    ).toBe('0x1::Coin::Transfer');
    expect(normalizeAptosFunctionId('0xAB::m::f')).toBe('0xab::m::f');
  });

  it('returns null for anything not in the plain form', () => {
    for (const value of [
      '1::coin::transfer',
      '0X1::coin::transfer',
      ' 0x1::coin::transfer',
      '0x1::coin::transfer ',
      '0x1::coin',
      '0x1::coin::transfer::x',
      '0x1::co in::transfer',
      `0x${'1'.repeat(65)}::coin::transfer`,
      undefined,
      {toString: () => '0x1::coin::transfer'},
    ]) {
      expect(normalizeAptosFunctionId(value)).toBeNull();
    }
  });
});

describe('reviewAptosTransaction', () => {
  it('shows an APT transfer without a warning', () => {
    const r = sign({
      function: '0x1::aptos_account::transfer',
      type_arguments: [],
      arguments: [TO, '150000000'],
    });
    expect(row(r, 'Function')).toBe('0x1::aptos_account::transfer');
    expect(row(r, 'Sends')).toBe(`1.5 APT to ${TO}`);
    expect(r.level).toBe('none');
    expect(r.blocked).toBe(false);
  });

  it('reads the payload each method signs', () => {
    const payload = {
      function: '0x1::coin::transfer',
      typeArguments: ['0x1::aptos_coin::AptosCoin'],
      functionArguments: [TO, 100000000],
    };
    expect(getAptosTxPayload('aptos_signTransaction', payload)).toBe(payload);
    expect(
      getAptosTxPayload('aptos_signAndSubmitTransaction', {
        transaction: payload,
      }),
    ).toBe(payload);
    const r = reviewAptosTransaction({
      method: 'aptos_signAndSubmitTransaction',
      signTypeData: {transaction: payload},
    });
    expect(row(r, 'Sends')).toBe(`1 APT to ${TO}`);
  });

  it('shows another coin or an asset in its smallest unit', () => {
    const coin = sign({
      function: '0x1::aptos_account::transfer_coins',
      type_arguments: ['0xf22b::asset::USDT'],
      arguments: [TO, '2500000'],
    });
    expect(row(coin, 'Sends')).toBe(`2500000 (smallest unit) to ${TO}`);
    expect(row(coin, 'Token')).toBe('0xf22b::asset::USDT');
    expect(coin.level).toBe('warn');
    expect(coin.reasons).toEqual([UNKNOWN_TOKEN_REASON]);
    const asset = sign({
      function: '0x1::primary_fungible_store::transfer',
      type_arguments: ['0x1::fungible_asset::Metadata'],
      arguments: ['0x357b', TO, '7'],
    });
    expect(row(asset, 'Sends')).toBe(`7 (smallest unit) to ${TO}`);
    expect(row(asset, 'Token')).toBe('0x357b');
    expect(asset.level).toBe('warn');
  });

  // The view shows the amount of the wallet's own tokens in whole units.
  it.each([
    ['0x00f22b::asset::usdt', '0xf22b::asset::USDT', false],
    ['0x357b', '0x0357B', true],
    ['0x357b::usdc::usdc', '0x357b', true],
  ])('knows a token of the wallet (%s)', (known, asset, isAsset) => {
    const r = reviewAptosTransaction({
      method: 'aptos_signTransaction',
      signTypeData: isAsset
        ? {
            function: '0x1::primary_fungible_store::transfer',
            arguments: [asset, TO, '7'],
          }
        : {
            function: '0x1::coin::transfer',
            type_arguments: [asset],
            arguments: [TO, '7'],
          },
      knownTokens: ['0x1::other::token', known],
    });
    expect(r.level).toBe('none');
    expect(r.rows.find(item => item.label === 'Sends').asset).toEqual({
      contract: known,
      amount: '7',
      suffix: ` to ${TO}`,
    });
  });

  it('does not take a coin for the asset of the same account', () => {
    const r = reviewAptosTransaction({
      method: 'aptos_signTransaction',
      signTypeData: {
        function: '0x1::coin::transfer',
        type_arguments: ['0x357b::evil::EVIL'],
        arguments: [TO, '7'],
      },
      knownTokens: ['0x357b::usdc::usdc', '0x357b'],
    });
    expect(r.level).toBe('warn');
  });

  it('shows APT sent as a fungible asset', () => {
    const r = sign({
      function: '0x1::primary_fungible_store::transfer',
      arguments: ['0x' + 'a'.padStart(64, '0'), TO, '150000000'],
    });
    expect(row(r, 'Sends')).toBe(`1.5 APT to ${TO}`);
    expect(r.level).toBe('none');
  });

  it('marks any other function as danger and shows its arguments', () => {
    const r = sign({
      function: '0xdead::router::swap',
      type_arguments: ['0x1::aptos_coin::AptosCoin'],
      arguments: ['100', {inner: TO}],
    });
    expect(r.level).toBe('danger');
    expect(r.blocked).toBe(false);
    expect(row(r, 'Arguments')).toBe(`["100",{"inner":"${TO}"}]`);
    expect(row(r, 'Type arguments')).toBe('["0x1::aptos_coin::AptosCoin"]');
  });

  it('treats a transfer whose amount it cannot read as an unknown call', () => {
    const r = sign({
      function: '0x1::aptos_account::transfer',
      arguments: [TO, 'lots'],
    });
    expect(row(r, 'Sends')).toBeUndefined();
    expect(r.level).toBe('danger');
  });

  it('blocks a function that changes who controls the account', () => {
    for (const fn of [
      '0x1::account::rotate_authentication_key_call',
      `0x${'0'.repeat(63)}1::account::rotate_authentication_key_call`,
      '0x1::account::offer_signer_capability',
      '0x1::account::upsert_ed25519_backup_key_on_keyless_account',
      '0x1::account::upsert_ed25519_backup_key_and_encrypt_dk',
      '0x1::account_abstraction::add_authentication_function',
      '0x1::account_abstraction::add_dispatchable_authentication_function',
      '0x1::multisig_account::create_with_existing_account_call',
      '0x1::multisig_account::create_with_existing_account_and_revoke_auth_key_call',
    ]) {
      const payload = {function: fn, arguments: ['0x' + 'cd'.repeat(32)]};
      const r = sign(payload);
      expect(r.blocked).toBe(true);
      expect(r.level).toBe('danger');
      expect(refusalOf(payload)).toMatch(/controls your Aptos/);
    }
  });

  it('leaves what takes such a right back, and a new shared account', () => {
    for (const fn of [
      '0x1::account::revoke_any_signer_capability',
      '0x1::account_abstraction::remove_authenticator',
      '0x1::multisig_account::create_with_owners',
    ]) {
      expect(sign({function: fn, arguments: []}).blocked).toBe(false);
    }
  });

  it('blocks a request for another account', () => {
    const wallet = `0x${'0'.repeat(62)}ab`;
    const payload = {
      function: '0x1::aptos_account::transfer',
      arguments: [TO, '1'],
    };
    const review = signTypeData =>
      reviewAptosTransaction({
        method: 'aptos_signAndSubmitTransaction',
        signTypeData,
        walletAddress: wallet,
      });
    expect(review({transaction: payload}).blocked).toBe(false);
    expect(review({transaction: payload, sender: '0xAB'}).blocked).toBe(false);
    for (const request of [
      {transaction: {...payload, multisigAddress: TO}},
      {transaction: {...payload, multisig_address: TO}},
      {...payload, multisigAddress: TO},
      {transaction: payload, sender: TO},
      {transaction: {...payload, sender: {data: [1]}}},
    ]) {
      expect(review(request).blocked).toBe(true);
      expect(review(request).reasons.join(' ')).toMatch(/another Aptos/);
    }
  });

  it('blocks a function id it cannot read', () => {
    for (const fn of [
      '1::account::rotate_authentication_key_call',
      undefined,
      7,
    ]) {
      const r = sign({function: fn, arguments: []});
      expect(r.blocked).toBe(true);
      expect(refusalOf({function: fn})).toMatch(/could not be read/);
    }
    expect(sign(undefined).blocked).toBe(true);
  });

  it('has no objection to an ordinary function', () => {
    expect(refusalOf({function: '0x1::aptos_account::transfer'})).toBeNull();
  });
});
