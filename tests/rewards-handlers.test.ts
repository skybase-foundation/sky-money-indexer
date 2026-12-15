import { describe, it } from 'vitest';
import { createTestIndexer } from 'envio';
import { nextPosition } from './helpers/effects';
import { byValue } from './helpers/sort';

// config.yaml sets address_format: lowercase, so event.srcAddress is lowercased
const FARMS = [
  { contract: 'RewardsUsdsSky', address: '0x0650caf159c5a49f711e8169d4336ecb9b950275', paysRewards: true },
  { contract: 'RewardsUsdsSpk', address: '0x173e314c7635b45322cd8cb14f44b312e079f3af', paysRewards: true },
  { contract: 'RewardsLsmkrUsds', address: '0x92282235a39be957ff1f37619fd22a9ae5507cb1', paysRewards: true },
  { contract: 'RewardsLsskyUsds', address: '0x38e4254bd82ed5ee97cd1c4278faae748d998865', paysRewards: true },
  { contract: 'RewardsLsskySpk', address: '0x99cbc0e4e6427f6939536ed24d1275b95ff77404', paysRewards: true },
  { contract: 'RewardsLsskySky', address: '0xb44c2fb4181d7cb06bdff34a46fdfe4a259b40fc', paysRewards: true },
  { contract: 'RewardsUsdsGrove', address: '0x4e41488c19cd35eb4de3083fc3e204854c75c86a', paysRewards: true },
  // The Chronicle points farm has no RewardPaid event.
  { contract: 'RewardsUsdsClePoints', address: '0x10ab606b067c9c461d8893c47c7512472e19e2ce', paysRewards: false },
] as const;

type Farm = (typeof FARMS)[number];
type PayingFarm = Extract<Farm, { paysRewards: true }>;

const USDS_SKY = FARMS[0];
const USDS_SPK = FARMS[1];
const LSSKY_USDS = FARMS[3];
const ALICE = '0x1111111111111111111111111111111111111111';
const BOB = '0x2222222222222222222222222222222222222222';
const STAKING_ENGINE = '0xce01c90de7fd1bcfa39e237fe6d8d9f569e8a6a3';

type Indexer = ReturnType<typeof createTestIndexer>;
type Simulated = NonNullable<NonNullable<Parameters<Indexer['process']>[0]['chains'][1]>['simulate']>[number];

const run = (indexer: Indexer, events: Simulated[]) => indexer.process({ chains: { 1: { simulate: events } } });

const base = <F extends Farm>(farm: F) =>
  ({ contract: farm.contract as F['contract'], srcAddress: farm.address, ...nextPosition() }) as const;
const staked = (farm: Farm, user: string, amount: bigint) =>
  ({ ...base(farm), event: 'Staked', params: { user, amount } }) as Simulated;
const withdrawn = (farm: Farm, user: string, amount: bigint) =>
  ({ ...base(farm), event: 'Withdrawn', params: { user, amount } }) as Simulated;
const referral = (farm: Farm, user: string, amount: bigint, ref: number) =>
  ({ ...base(farm), event: 'Referral', params: { referral: BigInt(ref), user, amount } }) as Simulated;
const rewardPaid = (farm: PayingFarm, user: string, reward: bigint) =>
  ({ ...base(farm), event: 'RewardPaid', params: { user, reward } }) as Simulated;

const rewardId = (farm: Farm) => `1-${farm.address}`;
const supplierId = (farm: Farm, user: string) => `${rewardId(farm)}-${user}`;

describe.each(FARMS)('$contract', (farm) => {
  it('keeps supplier balances, the supplied total and the TVL series across stakes and withdrawals', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      staked(farm, ALICE, 100n),
      staked(farm, BOB, 50n),
      withdrawn(farm, ALICE, 30n),
      referral(farm, BOB, 50n, 1004),
    ]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(farm))).toEqual({
      id: rewardId(farm),
      chainId: 1,
      address: farm.address,
      totalSupplied: 120n,
      totalRewardsClaimed: 0n,
      lockstakeActive: false,
      stakingEngineActive: false,
    });
    t.expect(await indexer.RewardSupplier.getOrThrow(supplierId(farm, ALICE))).toEqual({
      id: supplierId(farm, ALICE),
      chainId: 1,
      reward_id: rewardId(farm),
      user: ALICE,
      amount: 70n,
    });
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(farm, BOB))).amount).toBe(50n);

    const supplies = await indexer.RewardSupply.getAll();
    t.expect(supplies.map((s) => [s.user, s.amount, s.reward_id]).sort(byValue)).toEqual([
      [ALICE, 100n, rewardId(farm)],
      [BOB, 50n, rewardId(farm)],
    ]);
    const withdrawals = await indexer.RewardWithdraw.getAll();
    t.expect(withdrawals).toHaveLength(1);
    t.expect(withdrawals[0]).toMatchObject({ user: ALICE, amount: 30n, reward_id: rewardId(farm), chainId: 1 });

    // One TVL point per stake or withdrawal, holding the total after it.
    const tvl = (await indexer.TvlUpdate.getAll()).sort((a, b) => Number(a.blockNumber - b.blockNumber));
    t.expect(tvl.map((u) => u.amount)).toEqual([100n, 150n, 120n]);
    t.expect(tvl.every((u) => u.reward_id === rewardId(farm))).toBe(true);

    const referrals = await indexer.RewardReferral.getAll();
    t.expect(referrals).toHaveLength(1);
    t.expect(referrals[0]).toMatchObject({ referral: 1004, user: BOB, amount: 50n, reward_id: rewardId(farm) });
  });

  it.runIf(farm.paysRewards)('adds claims to totalRewardsClaimed and leaves the supplied side alone', async (t) => {
    const indexer = createTestIndexer();
    const paying = farm as PayingFarm;
    await run(indexer, [staked(farm, ALICE, 100n), rewardPaid(paying, ALICE, 7n), rewardPaid(paying, BOB, 5n)]);
    await run(indexer, [rewardPaid(paying, ALICE, 1n)]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(farm))).toMatchObject({
      totalSupplied: 100n,
      totalRewardsClaimed: 13n,
    });
    const claims = await indexer.RewardClaim.getAll();
    t.expect(claims.map((c) => [c.user, c.amount, c.reward_id]).sort(byValue)).toEqual([
      [ALICE, 1n, rewardId(farm)],
      [ALICE, 7n, rewardId(farm)],
      [BOB, 5n, rewardId(farm)],
    ]);
    // Claiming changes no balance and adds no TVL point.
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(farm, ALICE))).amount).toBe(100n);
    t.expect(await indexer.RewardSupplier.get(supplierId(farm, BOB))).toBeUndefined();
    t.expect(await indexer.TvlUpdate.getAll()).toHaveLength(1);
  });
});

describe('Rewards running totals', () => {
  it('accumulates across batches and returns to zero on a full exit', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [staked(USDS_SKY, ALICE, 100n)]);
    await run(indexer, [staked(USDS_SKY, ALICE, 25n), staked(USDS_SKY, BOB, 10n)]);
    t.expect((await indexer.Reward.getOrThrow(rewardId(USDS_SKY))).totalSupplied).toBe(135n);
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, ALICE))).amount).toBe(125n);

    await run(indexer, [withdrawn(USDS_SKY, ALICE, 125n), withdrawn(USDS_SKY, BOB, 10n)]);
    t.expect((await indexer.Reward.getOrThrow(rewardId(USDS_SKY))).totalSupplied).toBe(0n);
    // The supplier row stays, at zero.
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, ALICE))).amount).toBe(0n);
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, BOB))).amount).toBe(0n);
    t.expect(await indexer.TvlUpdate.getAll()).toHaveLength(5);
  });

  it('keeps each farm and each supplier separate', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      staked(USDS_SKY, ALICE, 100n),
      staked(USDS_SPK, ALICE, 40n),
      rewardPaid(USDS_SPK, ALICE, 3n),
      withdrawn(USDS_SKY, ALICE, 60n),
    ]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(USDS_SKY))).toMatchObject({
      totalSupplied: 40n,
      totalRewardsClaimed: 0n,
    });
    t.expect(await indexer.Reward.getOrThrow(rewardId(USDS_SPK))).toMatchObject({
      totalSupplied: 40n,
      totalRewardsClaimed: 3n,
    });
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, ALICE))).amount).toBe(40n);
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SPK, ALICE))).amount).toBe(40n);
    t.expect(await indexer.Reward.getAll()).toHaveLength(2);
  });

  it('records zero-amount events without moving any total', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      staked(USDS_SKY, ALICE, 100n),
      staked(USDS_SKY, BOB, 0n),
      withdrawn(USDS_SKY, ALICE, 0n),
      rewardPaid(USDS_SKY, ALICE, 0n),
    ]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(USDS_SKY))).toMatchObject({
      totalSupplied: 100n,
      totalRewardsClaimed: 0n,
    });
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, ALICE))).amount).toBe(100n);
    // A zero stake still creates the supplier row.
    t.expect((await indexer.RewardSupplier.getOrThrow(supplierId(USDS_SKY, BOB))).amount).toBe(0n);
    t.expect(await indexer.RewardSupply.getAll()).toHaveLength(2);
    t.expect(await indexer.RewardWithdraw.getAll()).toHaveLength(1);
    t.expect(await indexer.RewardClaim.getAll()).toHaveLength(1);
    t.expect((await indexer.TvlUpdate.getAll()).map((u) => u.amount)).toEqual([100n, 100n, 100n]);
  });
});

describe('Rewards events for a farm the indexer has not seen yet', () => {
  it('creates the Reward on a first claim, with nothing supplied', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [rewardPaid(USDS_SKY, ALICE, 9n)]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(USDS_SKY))).toEqual({
      id: rewardId(USDS_SKY),
      chainId: 1,
      address: USDS_SKY.address,
      totalSupplied: 0n,
      totalRewardsClaimed: 9n,
      lockstakeActive: false,
      stakingEngineActive: false,
    });
    t.expect(await indexer.RewardSupplier.getAll()).toHaveLength(0);
  });

  it('records a Referral without creating the Reward', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [referral(USDS_SKY, ALICE, 100n, 0)]);

    const referrals = await indexer.RewardReferral.getAll();
    t.expect(referrals).toHaveLength(1);
    t.expect(referrals[0]).toMatchObject({ referral: 0, user: ALICE, amount: 100n, reward_id: rewardId(USDS_SKY) });
    t.expect(await indexer.Reward.get(rewardId(USDS_SKY))).toBeUndefined();
  });

  it('keeps the engine flags set by AddFarm when stakes and claims update the Reward', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      {
        contract: 'StakingEngine',
        event: 'StakingAddFarm',
        srcAddress: STAKING_ENGINE,
        ...nextPosition(),
        params: { farm: LSSKY_USDS.address },
      },
      staked(LSSKY_USDS, ALICE, 100n),
      rewardPaid(LSSKY_USDS, ALICE, 4n),
      withdrawn(LSSKY_USDS, ALICE, 10n),
    ]);

    t.expect(await indexer.Reward.getOrThrow(rewardId(LSSKY_USDS))).toMatchObject({
      totalSupplied: 90n,
      totalRewardsClaimed: 4n,
      stakingEngineActive: true,
      lockstakeActive: false,
    });
  });
});
