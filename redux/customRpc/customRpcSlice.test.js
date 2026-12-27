import {
  customRpcSlice,
  updateCustomRpc,
} from 'dok-wallet-blockchain-networks/redux/customRpc/customRpcSlice';

const entry = (wallet, chain_name, customRpcUrl) => ({
  [`${chain_name}_${wallet}`]: {
    chain_name,
    chain_display_name: chain_name,
    customRpcUrl,
    walletClientId: wallet,
  },
});
const urls = state =>
  Object.fromEntries(
    Object.entries(state.customRpcList).map(([key, item]) => [
      key,
      item.customRpcUrl,
    ]),
  );
const saved = {
  customRpcList: {
    ...entry('w1', 'ethereum', 'https://one.example'),
    ...entry('w2', 'ethereum', 'https://two.example'),
    ...entry('hidden', 'ethereum', 'https://hidden.example'),
  },
};
const edit = payload => customRpcSlice.reducer(saved, updateCustomRpc(payload));

describe('updateCustomRpc', () => {
  it('leaves the servers of other wallets alone', () => {
    const state = edit({
      chain_name: 'ethereum',
      chain_display_name: 'Ethereum',
      customRpcUrl: 'https://new.example',
      wallets: ['w1'],
      edited: {chain_name: 'ethereum', wallets: ['w1']},
    });
    expect(urls(state)).toEqual({
      ethereum_w1: 'https://new.example',
      ethereum_w2: 'https://two.example',
      ethereum_hidden: 'https://hidden.example',
    });
  });

  it('removes the entry of a wallet that was taken out, and of the old network', () => {
    const state = edit({
      chain_name: 'polygon',
      chain_display_name: 'Polygon',
      customRpcUrl: 'https://new.example',
      wallets: ['w2'],
      edited: {chain_name: 'ethereum', wallets: ['w1', 'w2']},
    });
    expect(urls(state)).toEqual({
      polygon_w2: 'https://new.example',
      ethereum_hidden: 'https://hidden.example',
    });
  });

  it('only adds when the form was not opened with an entry', () => {
    const state = edit({
      chain_name: 'ethereum',
      chain_display_name: 'Ethereum',
      customRpcUrl: 'https://new.example',
      wallets: ['w3'],
    });
    expect(Object.keys(urls(state))).toHaveLength(4);
  });
});
