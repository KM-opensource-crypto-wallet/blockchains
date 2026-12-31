import {
  getWalletConnectExecutor,
  resolveWalletConnectCoin,
  toWalletConnectError,
} from 'dok-wallet-blockchain-networks/helper/walletConnectCoin';

const coins = [
  {chain_name: 'ethereum', symbol: 'ETH', type: 'coin', address: '0xAbC'},
  {chain_name: 'ethereum', symbol: 'USDT', type: 'token', address: '0xAbC'},
  {
    chain_name: 'hedera',
    symbol: 'HBAR',
    type: 'coin',
    address: '0xabc',
    accountId: '0.0.77',
  },
];

describe('resolveWalletConnectCoin', () => {
  it('prefers the native coin whose address matches, case-insensitively', () => {
    expect(
      resolveWalletConnectCoin({
        walletCoins: coins,
        chain_name: 'ethereum',
        walletAddress: '0xABC',
      }),
    ).toBe(coins[0]);
  });

  it('falls back to the chain native coin when the session address is another form (Hedera 0.0.N)', () => {
    expect(
      resolveWalletConnectCoin({
        walletCoins: coins,
        chain_name: 'hedera',
        walletAddress: '0.0.77',
      }),
    ).toBe(coins[2]);
  });

  it('never picks a token or a coin of another chain', () => {
    expect(
      resolveWalletConnectCoin({
        walletCoins: coins,
        chain_name: 'solana',
        walletAddress: '0xabc',
      }),
    ).toBeNull();
    expect(
      resolveWalletConnectCoin({walletCoins: coins, chain_name: undefined}),
    ).toBeNull();
  });
});

describe('getWalletConnectExecutor', () => {
  const evm = {name: 'evm'};
  const chain = {name: 'native', evm};

  it('uses the chain EVM executor for eip155 requests when it has one', () => {
    expect(getWalletConnectExecutor(chain, 'eip155:296')).toBe(evm);
  });

  it('uses the chain itself for its native namespace', () => {
    expect(getWalletConnectExecutor(chain, 'hedera:testnet')).toBe(chain);
  });

  it('uses the chain itself when it has no EVM executor (plain EVM chains)', () => {
    const plain = {name: 'evm-chain'};
    expect(getWalletConnectExecutor(plain, 'eip155:1')).toBe(plain);
    expect(getWalletConnectExecutor(plain, undefined)).toBe(plain);
  });
});

describe('toWalletConnectError', () => {
  it('forwards a chain-provided JSON-RPC error (HIP-820 code 9000)', () => {
    const e = new Error('precheck failed');
    e.jsonRpcError = {code: 9000, message: 'precheck failed', data: '10'};
    expect(toWalletConnectError(e)).toEqual({
      code: 9000,
      message: 'precheck failed',
      data: '10',
    });
  });

  it('says clearly that a transaction may have been sent', () => {
    const e = Object.assign(new Error('socket hang up'), {maybeSent: true});
    expect(toWalletConnectError(e)).toEqual({
      code: 5000,
      message: expect.stringMatching(/may have been sent.*before/i),
    });
  });

  it('maps any other failure to the generic user-facing code', () => {
    expect(toWalletConnectError(new Error('boom'))).toEqual({
      code: 5000,
      message: 'boom',
    });
    expect(toWalletConnectError(undefined)).toEqual({
      code: 5000,
      message: 'Transaction error',
    });
  });

  const messageOf = error => toWalletConnectError(error).message;

  // What ethers writes: a short sentence, and behind it all it was given.
  const ethersError = (shortMessage, info) =>
    Object.assign(new Error(`${shortMessage} (${info}, version=6.17.0)`), {
      shortMessage,
    });
  const key = '4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f3623';

  it.each([
    [
      'a value',
      'invalid BytesLike value',
      `argument="value", value="0x${key}"`,
    ],
    [
      'the address of a server',
      'server response 500 Server Error',
      'info={ "requestUrl": "https://node.test/v2/MYPAIDAPIKEY" }',
    ],
    [
      'a whole transaction',
      'insufficient funds for intrinsic transaction cost',
      'transaction={ "from": "0x1111" }',
    ],
  ])('gives the site only the sentence, not %s', (_, sentence, info) => {
    expect(messageOf(ethersError(sentence, info))).toBe(sentence);
  });

  it.each([
    ['a key', `Invalid hex string: ${key}`],
    [
      'a key with a wrong letter',
      `Invalid hex string: ${key.slice(0, 40)}zz${key.slice(42)}`,
    ],
    [
      'a key in base58',
      'bad key L1aW4aubDFB7yfras2S1mN3bqg9nwySY8nkoLmJebSLD5BWv3ENZ',
    ],
    ['a server', 'request to https://node.test/v3/abc failed'],
    ['a server by websocket', 'no answer from wss://node.test/abc'],
    ['a value', 'invalid value (argument="x", value="abc")'],
    [
      'a phrase',
      'invalid mnemonic: abandon ability able about above absent absorb abstract absurd abuse access accident',
    ],
    ['a very long text', 'no '.repeat(400)],
  ])('gives the site a fixed text instead of %s', (_, text) => {
    expect(messageOf(new Error(text))).toBe('Transaction error');
    // Also in the short sentence of a library, and in a protocol error.
    expect(messageOf(ethersError(text, 'x'))).toBe('Transaction error');
    const e = Object.assign(new Error(text), {
      jsonRpcError: {code: 9000, message: text, data: '10'},
    });
    expect(toWalletConnectError(e)).toEqual({
      code: 9000,
      message: 'Transaction error',
      data: '10',
    });
  });

  it.each([
    'Unsupported WalletConnect method: hedera_signAndExecuteTransaction',
    'Request changed after review',
    'Insufficient funds',
    'The network fee went up. Ask the site to send the request again.',
    'transaction 0.0.1001@1700000000.123456789 failed precheck with status INVALID_SIGNATURE',
    'This wallet is on Hedera mainnet; the dApp requested hedera:testnet.',
    'execution reverted: TRANSFER_AMOUNT_EXCEEDS_BALANCE',
  ])('keeps "%s"', text => {
    expect(messageOf(new Error(text))).toBe(text);
  });
});
