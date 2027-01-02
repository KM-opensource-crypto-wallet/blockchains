import {ethers, formatUnits} from 'ethers';
import maplePoolABI from '../../abis/maple_pool.json';
import mapleSyrupRouterABI from '../../abis/maple_syrup_router.json';
import mapleWithdrawalABI from '../../abis/maple_withdrawal.json';
import {readApy} from './apy';
import {estimateDepositGas} from './depositGas';

const MAPLE_DEPOSIT_DATA = ethers.encodeBytes32String('0:dokwallet');

// Returns { isSyrupLender: boolean }
const checkMapleSyrupLender = async walletAddress => {
  const query = `{ account(id: "${walletAddress.toLowerCase()}") { isSyrupLender } }`;
  const response = await fetch(MAPLE_GRAPHQL_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({query}),
  });
  const json = await response.json();
  return json?.data?.account?.isSyrupLender === true;
};

// Fetches authorization signature via Maple GraphQL for non-whitelisted wallets.
// v is raw (0 or 1) from the API and must be converted to 27/28 per Maple docs.
const fetchMapleAuthSignature = async (walletAddress, poolAddress) => {
  try {
    const query = `{ getPoolSignature(lender: "${walletAddress}", poolId: "${poolAddress}") { deadline bitmap r s v } }`;
    const response = await fetch(MAPLE_GRAPHQL_URL, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({query}),
    });
    const json = await response.json();
    const sig = json?.data?.getPoolSignature;
    if (!sig?.bitmap || !sig?.deadline || sig?.v == null) return null;
    const rawV = Number(sig.v);
    const v = rawV === 0 ? 27 : 28;
    const toHex = val => (String(val).startsWith('0x') ? val : `0x${val}`);
    return {
      bitmap: sig.bitmap,
      deadline: sig.deadline,
      v,
      r: toHex(sig.r),
      s: toHex(sig.s),
    };
  } catch {
    return null;
  }
};

// Maple Finance syrupUSDC and syrupUSDT vaults on Ethereum mainnet
const MAPLE_VAULT_BY_TOKEN = {
  '0xdAC17F958D2ee523a2206206994597C13D831ec7': {
    poolAddress: '0x356B8d89c1e1239Cbbb9dE4815c39A1474d5BA7D',
    routerAddress: '0xF007476Bb27430795138C511F18F821e8D1e5Ee2',
  },
  '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48': {
    poolAddress: '0x80ac24aA929eaF5013f6436cdA2a7ba190f5Cc0b',
    routerAddress: '0x134cCaaA4F1e4552eC8aEcb9E4A2360dDcF8df76',
  },
};

const MAPLE_GRAPHQL_URL = 'https://api.maple.finance/v2/graphql';

const getVaultConfig = contractAddress =>
  MAPLE_VAULT_BY_TOKEN[
    Object.keys(MAPLE_VAULT_BY_TOKEN).find(
      key => key.toLowerCase() === contractAddress?.toLowerCase(),
    )
  ];

const fetchMapleAPY = async poolAddress => {
  const query = `{ poolV2(id: "${poolAddress.toLowerCase()}") { weeklyApy } }`;
  const response = await fetch(MAPLE_GRAPHQL_URL, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({query}),
  });
  const json = await response.json();
  const raw = json?.data?.poolV2?.weeklyApy;
  if (raw == null) return null;
  // Maple returns raw integer; APY % = rawValue / 1e28
  return (parseFloat(raw) / 1e28).toFixed(2);
};

// What an unstaking has not paid out yet: its shares wait in Maple's queue.
// null: it could not be read.
const readWaitingAmount = async (pool, walletAddress, evmProvider) => {
  const contractAt = address =>
    new ethers.Contract(address, mapleWithdrawalABI, evmProvider);
  try {
    const queueAddress = await contractAt(
      await pool.manager(),
    ).withdrawalManager();
    const shares = await contractAt(queueAddress).userEscrowedShares(
      walletAddress,
    );
    return shares === 0n
      ? '0'
      : (await pool.convertToExitAssets(shares)).toString();
  } catch (error) {
    console.warn('[mapleProvider] queue not read:', error?.message);
    return null;
  }
};

// A wallet that is no lender yet authorizes itself in the same transaction.
const getDepositCall = ({router, isSyrupLender, authSig, amountInWei}) =>
  isSyrupLender
    ? {method: router.deposit, args: [amountInWei, MAPLE_DEPOSIT_DATA]}
    : {
        method: router.authorizeAndDeposit,
        args: [
          authSig.bitmap,
          authSig.deadline,
          authSig.v,
          authSig.r,
          authSig.s,
          amountInWei,
          MAPLE_DEPOSIT_DATA,
        ],
      };

export const mapleProvider = {
  icon: 'https://assets.kimlgrow.com/common/maple.png',
  name: 'Maple',
  apy: '0% APY',
  stakedAmount: '0',
  stakedAmountRaw: null,
  createStaking: async ({
    from,
    amountInWei,
    contractAddress,
    walletSigner,
    estimateGas,
    nonce,
  }) => {
    try {
      const config = getVaultConfig(contractAddress);
      if (!config)
        throw new Error(`No Maple vault for token: ${contractAddress}`);

      const [isSyrupLender, authSig] = await Promise.all([
        checkMapleSyrupLender(from),
        fetchMapleAuthSignature(from, config.poolAddress),
      ]);

      if (!isSyrupLender && !authSig)
        throw new Error(
          'Your wallet is not authorized to deposit into Maple Finance. Please complete verification at app.maple.finance before staking.',
        );

      let currentNonce = nonce;

      const router = new ethers.Contract(
        config.routerAddress,
        mapleSyrupRouterABI,
        walletSigner,
      );

      const {method, args} = getDepositCall({
        router,
        isSyrupLender,
        authSig,
        amountInWei,
      });
      const gasLimit =
        typeof estimateGas === 'bigint'
          ? estimateGas
          : await method.estimateGas(...args);
      const tx = await method.populateTransaction(...args, {gasLimit});
      tx.nonce = currentNonce;

      return tx;
    } catch (error) {
      console.log(error);
      throw error;
    }
  },
  getStakingAddress: async ({contractAddress}) => {
    const config = getVaultConfig(contractAddress);
    return {
      stakingProviderAddress: config.routerAddress,
    };
  },
  getEstimateFeeForStaking: async ({
    from,
    amountInWei,
    contractAddress,
    walletSigner,
  }) => {
    const config = getVaultConfig(contractAddress);
    if (!config)
      throw new Error(`No Maple vault found for token: ${contractAddress}`);

    const [isSyrupLender, authSig] = await Promise.all([
      checkMapleSyrupLender(from),
      fetchMapleAuthSignature(from, config.poolAddress),
    ]);

    if (!isSyrupLender && !authSig)
      throw new Error(
        'Your wallet is not authorized to deposit into Maple Finance. Please complete verification at app.maple.finance before staking.',
      );

    const router = new ethers.Contract(
      config.routerAddress,
      mapleSyrupRouterABI,
      walletSigner,
    );

    const estimateGas = await estimateDepositGas({
      estimate: () => {
        // The call createStaking sends: the plain deposit of a wallet that
        // is not a lender yet would be refused.
        const {method, args} = getDepositCall({
          router,
          isSyrupLender,
          authSig,
          amountInWei,
        });
        return method.estimateGas(...args);
      },
      fallback: 330_000n,
      providerName: 'Maple',
      contractAddress,
      owner: from,
      spender: config.routerAddress,
      amountInWei,
      walletSigner,
    });
    return {
      estimateGas,
      toAddress: config.routerAddress,
      value: amountInWei,
    };
  },
  unStaking: async ({
    from,
    contractAddress,
    walletSigner,
    estimateGas,
    amountInWei,
  }) => {
    try {
      const config = getVaultConfig(contractAddress);
      if (!config)
        throw new Error(`No Maple vault for token: ${contractAddress}`);

      const pool = new ethers.Contract(
        config.poolAddress,
        maplePoolABI,
        walletSigner,
      );

      let shares;
      if (amountInWei === ethers.MaxUint256 || amountInWei === undefined) {
        shares = await pool.balanceOf(from);
      } else {
        const userShares = await pool.balanceOf(from);
        const userAssets = await pool.convertToExitAssets(userShares);
        shares =
          BigInt(amountInWei) >= BigInt(userAssets)
            ? userShares
            : await pool.convertToExitShares(amountInWei);
      }

      const gasLimit =
        typeof estimateGas === 'bigint'
          ? estimateGas
          : await pool.requestRedeem.estimateGas(shares, from);

      // NOTE: Withdrawals are processed automatically by Maple. Expected processing time is typically
      // less than 2 days but can take up to 30 days depending on available liquidity.
      const tx = await pool.requestRedeem.populateTransaction(shares, from, {
        gasLimit,
      });

      return tx;
    } catch (error) {
      console.log(error);
      throw error;
    }
  },
  getEstimateFeeForDeactivateStaking: async ({
    from,
    contractAddress,
    walletSigner,
    amountInWei,
  }) => {
    try {
      const config = getVaultConfig(contractAddress);
      if (!config)
        throw new Error(`No Maple vault found for token: ${contractAddress}`);

      const pool = new ethers.Contract(
        config.poolAddress,
        maplePoolABI,
        walletSigner,
      );

      let shares;
      if (amountInWei === ethers.MaxUint256 || amountInWei === undefined) {
        shares = await pool.balanceOf(from);
      } else {
        const userShares = await pool.balanceOf(from);
        const userAssets = await pool.convertToExitAssets(userShares);
        shares =
          BigInt(amountInWei) >= BigInt(userAssets)
            ? userShares
            : await pool.convertToExitShares(amountInWei);
      }

      const estimateGas = await pool.requestRedeem.estimateGas(shares, from);
      return {
        estimateGas,
        toAddress: config.poolAddress,
        value: shares,
      };
    } catch (e) {
      console.error(
        'Error in mapleProvider getEstimateFeeForDeactivateStaking',
        e,
      );
      throw e;
    }
  },
  getStakingBalance: async (
    {evmProvider, address, contractAddress},
    _provider,
  ) => {
    try {
      const config = getVaultConfig(contractAddress);
      if (!config)
        throw new Error(`No Maple vault for token: ${contractAddress}`);

      const pool = new ethers.Contract(
        config.poolAddress,
        maplePoolABI,
        evmProvider,
      );
      const shares = await pool.balanceOf(address);

      return {
        stakingBalance: shares.toString() || '0',
        energyBalance: '0',
        bandwidthBalance: '0',
      };
    } catch (error) {
      console.error('[mapleProvider getStakingBalance] error:', error?.message);
      throw error;
    }
  },
  fetchData: async (
    {evmProvider, contractAddress, walletAddress, tokenDecimals},
    _provider,
  ) => {
    try {
      const config = getVaultConfig(contractAddress);
      if (!config) return null;

      const pool = new ethers.Contract(
        config.poolAddress,
        maplePoolABI,
        evmProvider,
      );

      const [totalAssets, userShares, apy, waitingAmount] = await Promise.all([
        pool.totalAssets(),
        walletAddress ? pool.balanceOf(walletAddress) : Promise.resolve(null),
        readApy(fetchMapleAPY(config.poolAddress)),
        walletAddress
          ? readWaitingAmount(pool, walletAddress, evmProvider)
          : Promise.resolve(undefined),
      ]);

      const totalStaked = formatUnits(totalAssets, tokenDecimals);

      let stakedAmount = null;
      let stakedAmountRaw = null;
      if (userShares !== null) {
        const assets = await pool.convertToExitAssets(userShares);
        stakedAmountRaw = assets.toString();
        stakedAmount = formatUnits(assets, tokenDecimals);
      }

      return {apy, stakedAmount, stakedAmountRaw, totalStaked, waitingAmount};
    } catch (error) {
      console.warn('[mapleProvider] fetchData error:', error);
      throw error;
    }
  },
};
