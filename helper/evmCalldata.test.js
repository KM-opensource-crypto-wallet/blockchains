import {ethers} from 'ethers';
import {
  decodeBatchExecuteCalls,
  decodeEvmCalldata,
  describeBatchExecuteError,
} from 'dok-wallet-blockchain-networks/helper/evmCalldata';
import batchAbi from 'dok-wallet-blockchain-networks/abis/contractABI.json';
import erc20Abi from 'dok-wallet-blockchain-networks/abis/erc20.json';
import erc1155Abi from 'dok-wallet-blockchain-networks/abis/erc1155.json';

const TO = '0x1111111111111111111111111111111111111111';
const FROM = '0x2222222222222222222222222222222222222222';

describe('decodeEvmCalldata', () => {
  it('treats missing or 0x data as empty', () => {
    expect(decodeEvmCalldata(undefined)).toEqual({kind: 'empty'});
    expect(decodeEvmCalldata('')).toEqual({kind: 'empty'});
    expect(decodeEvmCalldata('0x')).toEqual({kind: 'empty'});
  });

  it('decodes ERC-20 approve with named string args', () => {
    const data = new ethers.Interface(erc20Abi).encodeFunctionData('approve', [
      TO,
      ethers.MaxUint256,
    ]);
    expect(decodeEvmCalldata(data)).toEqual({
      kind: 'decoded',
      standard: 'ERC-20',
      method: 'approve',
      signature: 'approve(address,uint256)',
      args: {_spender: TO, _value: ethers.MaxUint256.toString()},
    });
  });

  it('decodes ERC-1155 batch transfers with array args', () => {
    const data = new ethers.Interface(erc1155Abi).encodeFunctionData(
      'safeBatchTransferFrom',
      [FROM, TO, [1n, 2n], [3n, 4n], '0x'],
    );
    const result = decodeEvmCalldata(data);
    expect(result.kind).toBe('decoded');
    expect(result.standard).toBe('ERC-1155');
    expect(result.method).toBe('safeBatchTransferFrom');
    expect(Object.values(result.args)).toEqual([
      FROM,
      TO,
      ['1', '2'],
      ['3', '4'],
      '0x',
    ]);
  });

  it('flags unknown selectors with the full calldata', () => {
    const data =
      '0xdeadbeef000000000000000000000000000000000000000000000000000000000000002a';
    expect(decodeEvmCalldata(data)).toEqual({
      kind: 'unknown',
      selector: '0xdeadbeef',
      data,
    });
  });

  it('flags non-hex data instead of throwing', () => {
    expect(decodeEvmCalldata('not hex')).toEqual({
      kind: 'unknown',
      data: 'not hex',
    });
  });
});

describe('decodeBatchExecuteCalls', () => {
  const batch = new ethers.Interface([
    'function execute((address to,uint256 value,bytes data)[] calls)',
  ]);
  const transfer = new ethers.Interface(erc20Abi).encodeFunctionData(
    'transfer',
    [TO, 5n],
  );

  it('returns every call of an execute transaction', () => {
    const data = batch.encodeFunctionData('execute', [
      [
        {to: TO, value: 7n, data: '0x'},
        {to: FROM, value: 0n, data: transfer},
      ],
    ]);
    expect(decodeBatchExecuteCalls(data)).toEqual([
      {to: ethers.getAddress(TO), value: '7', data: '0x'},
      {to: ethers.getAddress(FROM), value: '0', data: transfer},
    ]);
  });

  it('returns no calls for other calldata', () => {
    expect(decodeBatchExecuteCalls(transfer)).toEqual([]);
    expect(decodeBatchExecuteCalls('0x')).toEqual([]);
    expect(decodeBatchExecuteCalls(undefined)).toEqual([]);
  });
});

describe('call data with a filled-up address', () => {
  // ethers finds the function, and throws when the address is read.
  const data = `0x39509351${'01'.padEnd(24, '0')}${'33'.repeat(20)}${'f'.repeat(
    64,
  )}`;
  it('is unknown, like any other call it cannot read', () => {
    expect(decodeEvmCalldata(data)).toEqual({
      kind: 'unknown',
      selector: '0x39509351',
      data,
    });
    expect(
      decodeEvmCalldata(data.replace('0x39509351', '0x095ea7b3')).kind,
    ).toBe('unknown');
  });
});

describe('describeBatchExecuteError', () => {
  const batch = new ethers.Interface(batchAbi);
  const revert = (name, args) => ({
    code: 'CALL_EXCEPTION',
    data: batch.encodeErrorResult(name, args),
  });
  const errorString = message =>
    new ethers.Interface(['error Error(string)']).encodeErrorResult('Error', [
      message,
    ]);

  it('explains a batch over the contract limit', () => {
    expect(describeBatchExecuteError(revert('TooManyCalls', [33, 32]))).toBe(
      'The batch has 33 calls; at most 32 can be sent together. Remove some and try again.',
    );
  });

  it('names the failing call and its revert reason', () => {
    expect(
      describeBatchExecuteError(
        revert('CallFailed', [
          1,
          errorString('ERC20: transfer amount exceeds balance'),
        ]),
      ),
    ).toBe(
      "The batch's call 2 would fail: ERC20: transfer amount exceeds balance.",
    );
    expect(describeBatchExecuteError(revert('CallFailed', [0, '0x']))).toBe(
      "The batch's call 1 would fail.",
    );
  });

  it('explains the other batch contract errors', () => {
    expect(describeBatchExecuteError(revert('EmptyBatch', []))).toBe(
      'The batch has no calls.',
    );
    expect(describeBatchExecuteError(revert('InvalidTarget', [2, TO]))).toBe(
      "The batch's call 3 goes to an address that cannot receive it.",
    );
    expect(
      describeBatchExecuteError(revert('TokenCallReturnedFalse', [0, TO])),
    ).toBe("The batch's call 1 was refused by the token contract.");
    expect(describeBatchExecuteError(revert('Unauthorized', []))).toBe(
      'The batch can only be sent by the account itself.',
    );
  });

  it('finds the revert data where the RPC error nests it', () => {
    const data = batch.encodeErrorResult('EmptyBatch', []);
    expect(describeBatchExecuteError({info: {error: {data}}})).toBe(
      'The batch has no calls.',
    );
    expect(describeBatchExecuteError({error: {data}})).toBe(
      'The batch has no calls.',
    );
  });

  it('leaves every other error alone', () => {
    expect(describeBatchExecuteError({data: errorString('nope')})).toBeNull();
    expect(describeBatchExecuteError({data: '0xdeadbeef'})).toBeNull();
    expect(describeBatchExecuteError(new Error('timeout'))).toBeNull();
    expect(describeBatchExecuteError(undefined)).toBeNull();
  });
});
