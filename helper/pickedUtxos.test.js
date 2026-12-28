import {getPickedUtxos} from 'dok-wallet-blockchain-networks/helper/pickedUtxos';
import {
  currentTransferSlice,
  setCurrentTransferData,
  updateCurrentTransferData,
} from 'dok-wallet-blockchain-networks/redux/currentTransfer/currentTransferSlice';

const coin = {
  chain_name: 'bitcoin',
  address: 'bc1-one',
  deriveAddresses: [{address: 'bc1-one'}, {address: 'bc1-two'}],
};
const pickedOn = (...addresses) => ({
  selectedUTXOs: addresses.map((fromAddress, vout) => ({
    txid: 'aa',
    vout,
    fromAddress,
  })),
  selectedUTXOsValue: '0.3',
});
const NOTHING = {selectedUTXOs: undefined, selectedUTXOsValue: undefined};

describe('getPickedUtxos', () => {
  it.each([
    ['the main address', pickedOn('bc1-one')],
    ['several addresses of the coin', pickedOn('bc1-two', 'bc1-one')],
  ])('keeps coins picked on %s', (_, picked) => {
    expect(getPickedUtxos(coin, picked)).toEqual(picked);
  });

  it.each([
    ['another wallet', coin, pickedOn('bc1-of-another-wallet')],
    ['partly another wallet', coin, pickedOn('bc1-one', 'bc1-other')],
    [
      'a coin of another chain',
      {...coin, chain_name: 'ethereum'},
      pickedOn('bc1-one'),
    ],
    ['no coin', undefined, pickedOn('bc1-one')],
    ['no address', coin, pickedOn(undefined)],
    ['nothing picked', coin, {selectedUTXOs: [], selectedUTXOsValue: '0'}],
    ['no transfer', coin, undefined],
  ])('drops them for %s', (_, forCoin, picked) => {
    expect(getPickedUtxos(forCoin, picked)).toEqual(NOTHING);
  });
});

// The fee, the Max amount and the payment itself read them from the transfer.
describe('a transfer of another coin', () => {
  const {reducer, getInitialState} = currentTransferSlice;
  const read = ({transferData}) => ({
    selectedUTXOs: transferData.selectedUTXOs,
    selectedUTXOsValue: transferData.selectedUTXOsValue,
  });
  const chosen = reducer(
    getInitialState(),
    setCurrentTransferData(pickedOn('bc1-one')),
  );
  const staked = {chain_name: 'tron', address: 'T1'};

  it('takes over no picked coins', () => {
    expect(
      read(reducer(chosen, setCurrentTransferData({currentCoin: staked}))),
    ).toEqual(NOTHING);
    expect(
      read(
        reducer(
          chosen,
          updateCurrentTransferData({
            currentCoin: {...coin, address: 'bc1-x', deriveAddresses: []},
            ...pickedOn('bc1-one'),
          }),
        ),
      ),
    ).toEqual(NOTHING);
  });

  it('keeps them for their own coin', () => {
    expect(
      read(
        reducer(
          chosen,
          updateCurrentTransferData({
            currentCoin: coin,
            ...pickedOn('bc1-one'),
          }),
        ),
      ),
    ).toEqual(pickedOn('bc1-one'));
    expect(
      read(reducer(chosen, setCurrentTransferData({amount: '1'}))),
    ).toEqual(pickedOn('bc1-one'));
  });
});
