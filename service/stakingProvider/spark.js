import {ethers, formatUnits} from 'ethers';
import sparkAbi from '../../abis/spark_abi.json';
const SPARK_VAULT_BY_TOKEN = {
  '0xdAC17F958D2ee523a2206206994597C13D831ec7':
    '0xe2e7a17dFf93280dec073C995595155283e3C372', // USDT → spUSDT
  '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48':
    '0x28b3a8fb53b741a8fd78c0fb9a6b2393d896a43d', // USDC → spUSDC
};

const getSparkVaultAddress = contractAddress =>
  SPARK_VAULT_BY_TOKEN[
    Object.keys(SPARK_VAULT_BY_TOKEN).find(
      key => key.toLowerCase() === contractAddress?.toLowerCase(),
    )
  ];

// No rewards to claim: Spark's yield is in the price of the vault shares, and
// comes back with the deposit on Unstake. Paying out "rewards" separately
// would redeem shares of the deposit itself.
export const sparkProvider = {
  icon: 'https://assets.kimlgrow.com/common/spark.jpg',
  name: 'Spark',
  apy: '0% APY',
  stakedAmount: '0',
  createStaking: async ({
    from,
    amountInWei,
    contractAddress,
    walletSigner,
    estimateGas,
    nonce,
  }) => {
    try {
      const vaultAddress = getSparkVaultAddress(contractAddress);
      if (!vaultAddress)
        throw new Error(`No Spark vault for token: ${contractAddress}`);
      const vault = new ethers.Contract(vaultAddress, sparkAbi, walletSigner);

      let currentNonce = nonce;

      const gasLimit =
        typeof estimateGas === 'bigint'
          ? estimateGas
          : await vault.deposit.estimateGas(amountInWei, from);

      const tx = await vault.deposit.populateTransaction(amountInWei, from, {
        gasLimit,
      });
      tx.nonce = currentNonce;

      return tx;
    } catch (error) {
      console.log(error);
      throw error;
    }
  },
  getStakingAddress: async ({contractAddress}) => {
    const vaultAddress = getSparkVaultAddress(contractAddress);
    return {
      stakingProviderAddress: vaultAddress,
    };
  },
  getEstimateFeeForStaking: async ({
    from,
    amountInWei,
    contractAddress,
    walletSigner,
  }) => {
    const vaultAddress = getSparkVaultAddress(contractAddress);
    if (!vaultAddress)
      throw new Error(`No Spark vault found for token: ${contractAddress}`);

    const vault = new ethers.Contract(vaultAddress, sparkAbi, walletSigner);

    let estimateGas;
    try {
      // Works when allowance is already sufficient
      estimateGas = await vault.deposit.estimateGas(amountInWei, from);
      estimateGas = (estimateGas * 110n) / 100n; // add 10% buffer
    } catch (e) {
      console.log('error in estimateGas:', e?.message);
      estimateGas = 275_000n; // fallback when allowance not yet set
    }
    return {
      estimateGas,
      toAddress: vaultAddress,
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
      const vaultAddress = getSparkVaultAddress(contractAddress);
      if (!vaultAddress)
        throw new Error(`No Spark vault for token: ${contractAddress}`);
      const vault = new ethers.Contract(vaultAddress, sparkAbi, walletSigner);

      let shares;
      if (amountInWei === ethers.MaxUint256) {
        shares = await vault.balanceOf(from);
      } else {
        const userShares = await vault.balanceOf(from);
        const rawShares = await vault.convertToShares(amountInWei);
        // convertToShares can round UP, cap at actual balance to prevent revert
        shares = rawShares > userShares ? userShares : rawShares;
      }

      const gasLimit =
        typeof estimateGas === 'bigint'
          ? estimateGas
          : await vault.redeem.estimateGas(shares, from, from);

      const tx = await vault.redeem.populateTransaction(shares, from, from, {
        gasLimit,
      });

      return tx;
    } catch (error) {
      console.log(error);
      throw error;
    }
  },
  getStakingBalance: async ({evmProvider, address, contractAddress}) => {
    try {
      const vaultAddress = getSparkVaultAddress(contractAddress);
      if (!vaultAddress)
        throw new Error(`No Spark vault for token: ${contractAddress}`);

      const vault = new ethers.Contract(vaultAddress, sparkAbi, evmProvider);

      const sharesInWei = await vault.balanceOf(address);
      const shares = formatUnits(sharesInWei, 18); // vault shares are 18 decimals
      return {
        stakingBalance: shares.toString() || '0',
        energyBalance: '0',
        bandwidthBalance: '0',
      };
    } catch (error) {
      console.error('[aaveProvider getStakingBalance] error:', error?.message);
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
      const vaultAddress = getSparkVaultAddress(contractAddress);
      if (!vaultAddress)
        throw new Error(`No Spark vault found for token: ${contractAddress}`);

      const vault = new ethers.Contract(vaultAddress, sparkAbi, walletSigner);

      let shares;
      if (amountInWei === ethers.MaxUint256 || amountInWei === undefined) {
        shares = await vault.balanceOf(from);
      } else {
        const userShares = await vault.balanceOf(from);
        const rawShares = await vault.convertToShares(amountInWei);
        shares = rawShares > userShares ? userShares : rawShares;
      }

      const estimateGas = await vault.redeem.estimateGas(shares, from, from);
      return {
        estimateGas,
        toAddress: vaultAddress,
        value: shares,
      };
    } catch (e) {
      console.error('[sparkProvider getEstimateFeeForDeactivateStaking]', e);
      throw e;
    }
  },
  fetchData: async ({
    evmProvider,
    contractAddress,
    walletAddress,
    tokenDecimals,
  }) => {
    try {
      const vaultAddress = getSparkVaultAddress(contractAddress);
      if (!vaultAddress)
        throw new Error(`No Spark vault found for token: ${contractAddress}`);

      const vault = new ethers.Contract(vaultAddress, sparkAbi, evmProvider);

      const vsr = await vault.vsr();

      const RAY = 1e27;
      const SECONDS_PER_YEAR = 31536000;

      const vsrFloat = Number(vsr) / RAY;
      const supplyAPY = (Math.pow(vsrFloat, SECONDS_PER_YEAR) - 1) * 100;

      const result = supplyAPY.toFixed(2);
      console.log(`Spark Supply APY for ${contractAddress}:`, result + '%');

      const [totalAssets, userShares] = await Promise.all([
        vault.totalAssets(),
        walletAddress ? vault.balanceOf(walletAddress) : Promise.resolve(null),
      ]);

      const totalStaked = formatUnits(totalAssets, tokenDecimals);

      let stakedAmount = null;
      let stakedAmountRaw = null;
      if (userShares !== null) {
        const assets = await vault.convertToAssets(userShares);
        stakedAmountRaw = assets.toString();
        stakedAmount = formatUnits(assets, tokenDecimals);
      }

      return {apy: result, stakedAmount, stakedAmountRaw, totalStaked};
    } catch (error) {
      console.log(error);
      throw error;
    }
  },
};
