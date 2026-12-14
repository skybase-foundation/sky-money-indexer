import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestIndexer } from 'envio';
import { nextPosition, stubEffect } from './helpers/effects';
import { byValue } from './helpers/sort';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
// config.yaml sets address_format: lowercase, so event.srcAddress is lowercased
const ENGINE = '0x2b16c07d5fd5cc701a0a871eae2aad6da5fc8f12';
const OWNER = '0x912ffb0035be799c6257295523975acbb79cd81b';
const OTHER_OWNER = '0x1111111111111111111111111111111111111111';
const URN = '0x9aead4b882c02a8061255f20b2a97cead969f020';
const URN_2 = '0x9aead4b882c02a8061255f20b2a97cead969f021';
const OTHER_URN = '0x9aead4b882c02a8061255f20b2a97cead969f022';
const URN_ID = `1-${URN}`;
const TAKER = '0x3333333333333333333333333333333333333333';
const USR = '0x6666666666666666666666666666666666666666';
const MKR_SKY = '0xBDcFCA946b6CDd965f99a839e4435Bcdc1bc470B';
const RATE = 24_000n;
const TO = '0x2222222222222222222222222222222222222222';
const DELEGATE_A = '0x4444444444444444444444444444444444444444';
const DELEGATE_B = '0x5555555555555555555555555555555555555555';
const DELEGATE_A_ID = `1-${DELEGATE_A}`;
const DELEGATE_B_ID = `1-${DELEGATE_B}`;
const FARM_A = '0x38e4254bd82ed5ee97cd1c4278faae748d998865';
const FARM_B = '0xb44c2fb4181d7cb06bdff34a46fdfe4a259b40fc';

type Indexer = ReturnType<typeof createTestIndexer>;
type Simulated = NonNullable<NonNullable<Parameters<Indexer['process']>[0]['chains'][1]>['simulate']>[number];

const run = (indexer: Indexer, events: Simulated[]) => indexer.process({ chains: { 1: { simulate: events } } });

const base = () => ({ contract: 'LockstakeEngine', srcAddress: ENGINE, ...nextPosition() }) as const;
// Simulated events are loosely typed here: addresses are plain strings.
const sim = (event: object) => event as Simulated & ReturnType<typeof nextPosition>;
const who = { owner: OWNER, index: 0n };

const open = (owner = OWNER, index = 0n, urn = URN) =>
  sim({ ...base(), event: 'SealOpen', params: { owner, index, urn } });
const lock = (wad: bigint, ref = 0, owner = OWNER, index = 0n) =>
  sim({ ...base(), event: 'SealLock', params: { owner, index, wad, ref: BigInt(ref) } });
const free = (wad: bigint) =>
  sim({ ...base(), event: 'SealFree', params: { ...who, to: TO, wad, freed: wad - wad / 10n } });
const freeNoFee = (wad: bigint) =>
  sim({ ...base(), event: 'SealFreeNoFee', params: { ...who, to: TO, wad } });
const draw = (wad: bigint) => sim({ ...base(), event: 'SealDraw', params: { ...who, to: TO, wad } });
const wipe = (wad: bigint) => sim({ ...base(), event: 'SealWipe', params: { ...who, wad } });
const selectDelegate = (voteDelegate: string) =>
  sim({ ...base(), event: 'SealSelectVoteDelegate', params: { ...who, voteDelegate } });
const selectFarm = (farm: string, ref = 0) =>
  sim({ ...base(), event: 'SealSelectFarm', params: { ...who, farm, ref: BigInt(ref) } });
const getReward = (farm: string, amt: bigint) =>
  sim({ ...base(), event: 'GetReward', params: { ...who, farm, to: TO, amt } });
const onKick = (urn: string, wad: bigint) => sim({ ...base(), event: 'OnKick', params: { urn, wad } });
const addFarm = (farm: string) => sim({ ...base(), event: 'SealAddFarm', params: { farm } });
const lockSky = (skyWad: bigint, ref = 0) =>
  sim({ ...base(), event: 'LockSky', params: { ...who, skyWad, ref: BigInt(ref) } });
const freeSky = (skyWad: bigint) =>
  sim({ ...base(), event: 'FreeSky', params: { ...who, to: TO, skyWad, skyFreed: skyWad - skyWad / 10n } });
const onTake = (urn: string, wad: bigint) => sim({ ...base(), event: 'OnTake', params: { urn, who: TAKER, wad } });
const onRemove = (urn: string, sold: bigint) =>
  sim({ ...base(), event: 'OnRemove', params: { urn, sold, burn: 0n, refund: 0n } });
const delFarm = (farm: string) => sim({ ...base(), event: 'SealDelFarm', params: { farm } });
const createDelegate = (voteDelegate: string) =>
  sim({
    contract: 'DelegateFactoryV3',
    event: 'CreateVoteDelegate',
    ...nextPosition(),
    params: { usr: `0x${voteDelegate.slice(2, 4).repeat(19)}ff`, voteDelegate },
  });

describe('LockstakeEngine locks and frees', () => {
  it('keeps the running mkrLocked total across Lock, Free and FreeNoFee', async (t) => {
    const indexer = createTestIndexer();
    const openEvent = open();
    await run(indexer, [openEvent, lock(100n, 7), lock(50n), free(30n), freeNoFee(20n)]);

    const urn = await indexer.SealUrn.getOrThrow(URN_ID);
    t.expect(urn).toMatchObject({
      address: URN,
      owner: OWNER,
      index: 0n,
      mkrLocked: 100n,
      usdsDebt: 0n,
      auctionsCount: 0n,
      // The urn keeps the block and transaction of its Open, not of later events.
      blockNumber: BigInt(openEvent.block.number),
      blockTimestamp: BigInt(openEvent.block.timestamp),
      transactionHash: openEvent.transaction.hash,
    });
    t.expect(urn.voteDelegate_id).toBeUndefined();
    t.expect(urn.reward_id).toBeUndefined();

    const opens = await indexer.SealOpen.getAll();
    t.expect(opens).toHaveLength(1);
    t.expect(opens[0]).toMatchObject({ owner: OWNER, index: 0n, urn: URN, chainId: 1 });

    const locks = await indexer.SealLock.getAll();
    t.expect(locks.map((l) => [l.urn_id, l.wad, l.ref]).sort(byValue)).toEqual([
      [URN_ID, 50n, 0],
      [URN_ID, 100n, 7],
    ]);

    const frees = await indexer.SealFree.getAll();
    t.expect(frees).toHaveLength(1);
    t.expect(frees[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO, wad: 30n, freed: 27n });

    const freesNoFee = await indexer.SealFreeNoFee.getAll();
    t.expect(freesNoFee).toHaveLength(1);
    t.expect(freesNoFee[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO, wad: 20n });
  });

  it('accumulates across separate batches', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n)]);
    await run(indexer, [lock(25n)]);
    await run(indexer, [free(125n)]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(0n);
    t.expect(await indexer.SealLock.getAll()).toHaveLength(2);
  });

  it('records a zero-wad Lock and Free without moving the total', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), lock(0n), free(0n), freeNoFee(0n)]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(100n);
    t.expect(await indexer.SealLock.getAll()).toHaveLength(2);
    t.expect(await indexer.SealFree.getAll()).toHaveLength(1);
    t.expect(await indexer.SealFreeNoFee.getAll()).toHaveLength(1);
  });

  it('keeps urns of different owners and indexes apart', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      open(OWNER, 0n, URN),
      open(OWNER, 1n, URN_2),
      open(OTHER_OWNER, 0n, OTHER_URN),
      lock(100n, 0, OWNER, 0n),
      lock(20n, 0, OWNER, 1n),
      lock(3n, 0, OTHER_OWNER, 0n),
    ]);

    t.expect(await indexer.SealUrn.getOrThrow(`1-${URN}`)).toMatchObject({ owner: OWNER, index: 0n, mkrLocked: 100n });
    t.expect(await indexer.SealUrn.getOrThrow(`1-${URN_2}`)).toMatchObject({ owner: OWNER, index: 1n, mkrLocked: 20n });
    t.expect(await indexer.SealUrn.getOrThrow(`1-${OTHER_URN}`)).toMatchObject({
      owner: OTHER_OWNER,
      index: 0n,
      mkrLocked: 3n,
    });
    t.expect(await indexer.UrnOwnerIndex.getAll()).toHaveLength(3);
  });
});

describe('LockstakeEngine draws and wipes', () => {
  it('keeps the running usdsDebt total and leaves mkrLocked alone', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(1000n), draw(400n), draw(100n), wipe(150n)]);

    const urn = await indexer.SealUrn.getOrThrow(URN_ID);
    t.expect(urn.usdsDebt).toBe(350n);
    t.expect(urn.mkrLocked).toBe(1000n);

    const draws = await indexer.SealDraw.getAll();
    t.expect(draws.map((d) => d.wad).sort(byValue)).toEqual([100n, 400n]);
    t.expect(draws[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO });

    const wipes = await indexer.SealWipe.getAll();
    t.expect(wipes).toHaveLength(1);
    t.expect(wipes[0]).toMatchObject({ urn_id: URN_ID, index: 0n, wad: 150n });

    await run(indexer, [wipe(350n)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).usdsDebt).toBe(0n);
  });
});

describe('LockstakeEngine vote delegate selection', () => {
  it('moves the locked amount between delegates as the urn selects, re-selects and undelegates', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), createDelegate(DELEGATE_B), open(), lock(100n)]);
    const firstSelect = selectDelegate(DELEGATE_A);
    await run(indexer, [firstSelect]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 100n, delegators: 1 });
    t.expect(await indexer.Delegation.getOrThrow(`${DELEGATE_A_ID}-${OWNER}`)).toMatchObject({
      delegator: OWNER,
      delegate_id: DELEGATE_A_ID,
      amount: 100n,
      timestamp: BigInt(firstSelect.block.timestamp),
    });
    const history = await indexer.DelegationHistory.getAll();
    t.expect(history).toHaveLength(1);
    t.expect(history[0]).toMatchObject({
      delegator: OWNER,
      delegate_id: DELEGATE_A_ID,
      amount: 100n,
      accumulatedAmount: 100n,
      isLockstake: true,
      isStakingEngine: false,
      txnHash: firstSelect.transaction.hash,
    });

    // Locks and frees while delegated follow through to the delegate.
    await run(indexer, [lock(50n), free(10n), freeNoFee(15n)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(125n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 125n, delegators: 1 });
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_A_ID}-${OWNER}`)).amount).toBe(125n);

    // Switching delegate frees the whole balance from A and locks it on B.
    await run(indexer, [selectDelegate(DELEGATE_B)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_B_ID);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).toMatchObject({ totalDelegated: 125n, delegators: 1 });
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_A_ID}-${OWNER}`)).amount).toBe(0n);
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_B_ID}-${OWNER}`)).amount).toBe(125n);

    // Selecting the zero address undelegates.
    await run(indexer, [selectDelegate(ZERO_ADDRESS)]);
    const urn = await indexer.SealUrn.getOrThrow(URN_ID);
    t.expect(urn.voteDelegate_id).toBeUndefined();
    t.expect(urn.mkrLocked).toBe(125n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });

    // A lock after undelegating reaches no delegate.
    await run(indexer, [lock(5n)]);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).totalDelegated).toBe(0n);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).totalDelegated).toBe(0n);

    const selects = await indexer.SealSelectVoteDelegate.getAll();
    t.expect(selects.map((s) => s.voteDelegate_id).sort(byValue)).toEqual([DELEGATE_A_ID, DELEGATE_B_ID, undefined]);
    t.expect(selects.every((s) => s.urn_id === URN_ID && s.index === 0n)).toBe(true);

    // select A (+100), lock (+50), free (-10), freeNoFee (-15), A->B (-125, +125), undelegate (-125)
    const amounts = (await indexer.DelegationHistory.getAll()).map((h) => h.amount).sort((a, b) => Number(a - b));
    t.expect(amounts).toEqual([-125n, -125n, -15n, -10n, 50n, 100n, 125n]);
  });

  it('writes no delegation when an empty urn selects a delegate, then counts the first lock', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), selectDelegate(DELEGATE_A)]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });
    t.expect(await indexer.Delegation.getAll()).toHaveLength(0);
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(0);

    // A zero-wad lock must not create a delegator either.
    await run(indexer, [lock(0n)]);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).delegators).toBe(0);
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(0);

    await run(indexer, [lock(40n)]);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 40n, delegators: 1 });

    // Undelegating an urn that was emptied again leaves the delegate at zero.
    await run(indexer, [free(40n), selectDelegate(ZERO_ADDRESS)]);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(2);
  });

  it('records an undelegation for an urn that never had a delegate', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), selectDelegate(ZERO_ADDRESS)]);

    const selects = await indexer.SealSelectVoteDelegate.getAll();
    t.expect(selects).toHaveLength(1);
    t.expect(selects[0].voteDelegate_id).toBeUndefined();
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(0);
  });

  // Current behaviour, pinned so a change is deliberate: the handler assumes the
  // delegate "should always be found" and drops the event when it is not.
  it('ignores the selection of a delegate the indexer has never seen', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), lock(100n), selectDelegate(DELEGATE_A)]);
    await run(indexer, [selectDelegate(DELEGATE_B)]);

    t.expect(await indexer.SealSelectVoteDelegate.getAll()).toHaveLength(1);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).totalDelegated).toBe(100n);
    t.expect(await indexer.Delegate.get(DELEGATE_B_ID)).toBeUndefined();
  });
});

describe('LockstakeEngine farm selection', () => {
  it('points the urn at the selected farm and records every selection', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), selectFarm(FARM_A, 12)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).reward_id).toBe(`1-${FARM_A}`);

    await run(indexer, [selectFarm(FARM_B), selectFarm(FARM_B)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).reward_id).toBe(`1-${FARM_B}`);

    const selects = await indexer.SealSelectReward.getAll();
    t.expect(selects.map((s) => [s.reward_id, s.ref]).sort(byValue)).toEqual([
      [`1-${FARM_A}`, 12],
      [`1-${FARM_B}`, 0],
      [`1-${FARM_B}`, 0],
    ]);
    t.expect(selects.every((s) => s.urn_id === URN_ID && s.index === 0n)).toBe(true);
    // Selecting a farm never creates the Reward entity itself.
    t.expect(await indexer.Reward.getAll()).toHaveLength(0);
  });

  it('keeps the delegate and the locked amount when the farm changes', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), lock(100n), selectDelegate(DELEGATE_A), selectFarm(FARM_A)]);

    t.expect(await indexer.SealUrn.getOrThrow(URN_ID)).toMatchObject({
      mkrLocked: 100n,
      voteDelegate_id: DELEGATE_A_ID,
      reward_id: `1-${FARM_A}`,
    });
  });

  it('toggles lockstakeActive on AddFarm and DelFarm without touching the other Reward fields', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [addFarm(FARM_A)]);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_A}`)).toEqual({
      id: `1-${FARM_A}`,
      chainId: 1,
      address: FARM_A,
      totalSupplied: 0n,
      totalRewardsClaimed: 0n,
      stakingEngineActive: false,
      lockstakeActive: true,
    });

    indexer.Reward.set({
      id: `1-${FARM_B}`,
      chainId: 1,
      address: FARM_B,
      totalSupplied: 500n,
      totalRewardsClaimed: 7n,
      stakingEngineActive: true,
      lockstakeActive: false,
    });
    await run(indexer, [addFarm(FARM_B), delFarm(FARM_A)]);
    t.expect((await indexer.Reward.getOrThrow(`1-${FARM_A}`)).lockstakeActive).toBe(false);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_B}`)).toMatchObject({
      totalSupplied: 500n,
      totalRewardsClaimed: 7n,
      stakingEngineActive: true,
      lockstakeActive: true,
    });

    await run(indexer, [delFarm(FARM_B)]);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_B}`)).toMatchObject({
      stakingEngineActive: true,
      lockstakeActive: false,
    });
  });
});

describe('LockstakeEngine reward claims and liquidations', () => {
  it('records GetReward against the urn without changing it', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), selectFarm(FARM_A)]);
    const before = await indexer.SealUrn.getOrThrow(URN_ID);
    await run(indexer, [getReward(FARM_A, 33n), getReward(FARM_A, 0n)]);

    const claims = await indexer.SealGetReward.getAll();
    t.expect(claims.map((c) => c.amt).sort(byValue)).toEqual([0n, 33n]);
    t.expect(claims[0]).toMatchObject({ urn_id: URN_ID, index: 0n, reward: FARM_A, to: TO });
    t.expect(await indexer.SealUrn.getOrThrow(URN_ID)).toEqual(before);
  });

  it('counts auctions on OnKick', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), onKick(URN, 60n), onKick(URN, 40n)]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).auctionsCount).toBe(2n);
    const kicks = await indexer.SealOnKick.getAll();
    t.expect(kicks.map((k) => k.wad).sort(byValue)).toEqual([40n, 60n]);
    t.expect(kicks.every((k) => k.urn_id === URN_ID)).toBe(true);
  });

  it('records OnTake without changing the urn and closes an auction on OnRemove', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), onKick(URN, 60n), onKick(URN, 40n)]);
    const before = await indexer.SealUrn.getOrThrow(URN_ID);

    await run(indexer, [onTake(URN, 25n)]);
    const takes = await indexer.SealOnTake.getAll();
    t.expect(takes).toHaveLength(1);
    t.expect(takes[0]).toMatchObject({ urn_id: URN_ID, who: TAKER, wad: 25n });
    t.expect(await indexer.SealUrn.getOrThrow(URN_ID)).toEqual(before);

    await run(indexer, [onRemove(URN, 60n)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).auctionsCount).toBe(1n);
    const removes = await indexer.SealOnRemove.getAll();
    t.expect(removes).toHaveLength(1);
    t.expect(removes[0]).toMatchObject({ urn_id: URN_ID, sold: 60n });

    await run(indexer, [onRemove(URN, 40n)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).auctionsCount).toBe(0n);
  });

  it('creates a placeholder urn when OnKick names an urn that was never opened', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [onKick(URN, 60n)]);

    t.expect(await indexer.SealUrn.getOrThrow(URN_ID)).toMatchObject({
      address: URN,
      owner: ZERO_ADDRESS,
      mkrLocked: 0n,
      auctionsCount: 1n,
    });
  });
});

// Suspected bug, see the PR description. On chain, onKick takes `wad` out of
// the urn's collateral and resets its delegate to the zero address without
// emitting Free or SelectVoteDelegate, so OnKick is the only signal.
// The setup runs and is checked outside the expected failures, and each
// it.fails holds one expectation, so a broken setup or a partial fix shows up.
describe('LockstakeEngine OnKick on a delegated urn (suspected bug)', () => {
  let indexer: Indexer;

  beforeAll(async () => {
    indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), lock(100n), selectDelegate(DELEGATE_A)]);
    expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(100n);
    expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 100n, delegators: 1 });
    await run(indexer, [onKick(URN, 100n)]);
  });

  it('records the kick and counts the auction', async (t) => {
    t.expect(await indexer.SealOnKick.getAll()).toHaveLength(1);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).auctionsCount).toBe(1n);
  });

  it.fails('takes the kicked collateral out of the urn', async (t) => {
    const urn = await indexer.SealUrn.getOrThrow(URN_ID);
    t.expect(urn.mkrLocked).toBe(0n);
  });

  it.fails('clears the delegate of the urn', async (t) => {
    const urn = await indexer.SealUrn.getOrThrow(URN_ID);
    t.expect(urn.voteDelegate_id).toBeUndefined();
  });

  it.fails('takes the kicked collateral away from the delegate', async (t) => {
    const delegate = await indexer.Delegate.getOrThrow(DELEGATE_A_ID);
    t.expect(delegate.totalDelegated).toBe(0n);
  });
});

describe('LockstakeEngine urns opened before the indexer started', () => {
  let restore = () => {};
  afterEach(() => restore());

  it('resolves the urn through the stubbed ownerUrns read and credits it', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readOwnerUrnsEffect', () => URN);
    restore = stub.restore;

    const lockEvent = lock(100n);
    await run(indexer, [lockEvent, draw(40n)]);

    t.expect(await indexer.SealUrn.getOrThrow(URN_ID)).toMatchObject({
      address: URN,
      // Nothing but Open sets the owner.
      owner: ZERO_ADDRESS,
      mkrLocked: 100n,
      usdsDebt: 40n,
    });
    t.expect(stub.calls[0]).toEqual({
      chainId: 1,
      engineAddress: ENGINE,
      owner: OWNER,
      index: 0n,
      blockNumber: BigInt(lockEvent.block.number),
    });
  });

  it('fails the batch instead of writing a phantom urn when the ownerUrns read fails', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readOwnerUrnsEffect', () => {
      throw new Error('ownerUrns read failed');
    });
    restore = stub.restore;

    await t.expect(run(indexer, [lock(100n)])).rejects.toThrow(/ownerUrns read failed/);
    t.expect(stub.calls.length).toBeGreaterThan(0);
    t.expect(await indexer.SealUrn.getAll()).toHaveLength(0);
    t.expect(await indexer.SealLock.getAll()).toHaveLength(0);
  });
});

describe('LockstakeEngine SKY locks and frees', () => {
  let restore = () => {};
  afterEach(() => restore());

  it('converts SKY to MKR at the MkrSky rate for the urn total and the delegate', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readMkrSkyRateEffect', () => RATE);
    restore = stub.restore;

    await run(indexer, [createDelegate(DELEGATE_A), open(), selectDelegate(DELEGATE_A), lockSky(100n * RATE, 9)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(100n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 100n, delegators: 1 });

    // MKR and SKY locks add up in the same MKR-denominated total.
    await run(indexer, [lock(10n), freeSky(50n * RATE)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(60n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 60n, delegators: 1 });

    await run(indexer, [freeSky(60n * RATE)]);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(0n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });

    // The records keep the SKY amounts as emitted.
    const locks = await indexer.SealLockSky.getAll();
    t.expect(locks).toHaveLength(1);
    t.expect(locks[0]).toMatchObject({ urn_id: URN_ID, index: 0n, wad: 100n * RATE, ref: 9 });
    const frees = await indexer.SealFreeSky.getAll();
    t.expect(frees.map((f) => [f.skyWad, f.skyFreed]).sort(byValue)).toEqual([
      [50n * RATE, 45n * RATE],
      [60n * RATE, 54n * RATE],
    ]);
    t.expect(frees[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO });

    t.expect(stub.calls.length).toBeGreaterThan(0);
    t.expect(stub.calls[0]).toEqual({ chainId: 1, mkrSkyAddress: MKR_SKY });
  });

  it('rounds a SKY amount below one MKR wei down to nothing', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readMkrSkyRateEffect', () => RATE);
    restore = stub.restore;

    await run(indexer, [createDelegate(DELEGATE_A), open(), selectDelegate(DELEGATE_A), lockSky(RATE - 1n), lockSky(0n)]);

    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(0n);
    t.expect(await indexer.SealLockSky.getAll()).toHaveLength(2);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(0);
  });

  it('fails the batch when the rate cannot be read', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readMkrSkyRateEffect', () => {
      throw new Error('rate read failed');
    });
    restore = stub.restore;

    await run(indexer, [open()]);
    await t.expect(run(indexer, [lockSky(100n * RATE)])).rejects.toThrow(/rate read failed/);
    t.expect(stub.calls.length).toBeGreaterThan(0);
    t.expect((await indexer.SealUrn.getOrThrow(URN_ID)).mkrLocked).toBe(0n);
    t.expect(await indexer.SealLockSky.getAll()).toHaveLength(0);
  });
});

describe('LockstakeEngine permissions', () => {
  it('records Rely, Deny, Hope and Nope', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [
      sim({ ...base(), event: 'SealRely', params: { usr: USR } }),
      sim({ ...base(), event: 'SealDeny', params: { usr: USR } }),
      sim({ ...base(), event: 'Hope', params: { ...who, usr: USR } }),
      sim({ ...base(), event: 'Nope', params: { owner: OWNER, index: 3n, usr: USR } }),
    ]);

    const relies = await indexer.SealRely.getAll();
    t.expect(relies).toHaveLength(1);
    t.expect(relies[0]).toMatchObject({ usr: USR, chainId: 1 });
    const denies = await indexer.SealDeny.getAll();
    t.expect(denies).toHaveLength(1);
    t.expect(denies[0]).toMatchObject({ usr: USR, chainId: 1 });
    const hopes = await indexer.SealHope.getAll();
    t.expect(hopes).toHaveLength(1);
    t.expect(hopes[0]).toMatchObject({ owner: OWNER, index: 0n, usr: USR });
    const nopes = await indexer.SealNope.getAll();
    t.expect(nopes).toHaveLength(1);
    t.expect(nopes[0]).toMatchObject({ owner: OWNER, index: 3n, usr: USR });
    // None of these touch an urn.
    t.expect(await indexer.SealUrn.getAll()).toHaveLength(0);
  });
});
