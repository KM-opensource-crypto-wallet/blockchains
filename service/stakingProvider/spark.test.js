/**
 * Spark pays its yield inside the vault's share price: there is no separate
 * reward to claim. Claiming "rewards" there took money out of the deposit,
 * so Spark offers no rewards; the whole deposit comes back with Unstake.
 *
 *   npx jest dok-wallet-blockchain-networks/service/stakingProvider/spark.test.js
 */
import {sparkProvider} from 'dok-wallet-blockchain-networks/service/stakingProvider/spark';

describe('sparkProvider', () => {
  it.each(['getRewards', 'claimRewards', 'getEstimateFeeForClaimRewards'])(
    'has no %s',
    name => {
      expect(sparkProvider[name]).toBeUndefined();
    },
  );

  it.each(['createStaking', 'unStaking', 'fetchData', 'getStakingBalance'])(
    'still has %s',
    name => {
      expect(typeof sparkProvider[name]).toBe('function');
    },
  );
});
