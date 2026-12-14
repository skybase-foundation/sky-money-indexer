import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestIndexer } from 'envio';
import { nextPosition, stubEffect } from './helpers/effects';
import { byValue } from './helpers/sort';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
// config.yaml sets address_format: lowercase, so event.srcAddress is lowercased
const ENGINE = '0xce01c90de7fd1bcfa39e237fe6d8d9f569e8a6a3';
const OWNER = '0x912ffb0035be799c6257295523975acbb79cd81b';
const OTHER_OWNER = '0x1111111111111111111111111111111111111111';
const URN = '0x9aead4b882c02a8061255f20b2a97cead969f020';
const URN_2 = '0x9aead4b882c02a8061255f20b2a97cead969f021';
const OTHER_URN = '0x9aead4b882c02a8061255f20b2a97cead969f022';
const URN_ID = `1-${URN}`;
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

const base = () => ({ contract: 'StakingEngine', srcAddress: ENGINE, ...nextPosition() }) as const;
// Simulated events are loosely typed here: addresses are plain strings.
const sim = (event: object) => event as Simulated & ReturnType<typeof nextPosition>;
const who = { owner: OWNER, index: 0n };

const open = (owner = OWNER, index = 0n, urn = URN) =>
  sim({ ...base(), event: 'StakingOpen', params: { owner, index, urn } });
const lock = (wad: bigint, ref = 0, owner = OWNER, index = 0n) =>
  sim({ ...base(), event: 'StakingLock', params: { owner, index, wad, ref: BigInt(ref) } });
const free = (wad: bigint) =>
  sim({ ...base(), event: 'StakingFree', params: { ...who, to: TO, wad, freed: wad } });
const freeNoFee = (wad: bigint) =>
  sim({ ...base(), event: 'StakingFreeNoFee', params: { ...who, to: TO, wad } });
const draw = (wad: bigint) => sim({ ...base(), event: 'StakingDraw', params: { ...who, to: TO, wad } });
const wipe = (wad: bigint) => sim({ ...base(), event: 'StakingWipe', params: { ...who, wad } });
const selectDelegate = (voteDelegate: string) =>
  sim({ ...base(), event: 'StakingSelectVoteDelegate', params: { ...who, voteDelegate } });
const selectFarm = (farm: string, ref = 0) =>
  sim({ ...base(), event: 'StakingSelectFarm', params: { ...who, farm, ref: BigInt(ref) } });
const getReward = (farm: string, amt: bigint) =>
  sim({ ...base(), event: 'StakingGetReward', params: { ...who, farm, to: TO, amt } });
const onKick = (urn: string, wad: bigint) => sim({ ...base(), event: 'StakingOnKick', params: { urn, wad } });
const addFarm = (farm: string) => sim({ ...base(), event: 'StakingAddFarm', params: { farm } });
const delFarm = (farm: string) => sim({ ...base(), event: 'StakingDelFarm', params: { farm } });
const createDelegate = (voteDelegate: string) =>
  sim({
    contract: 'DelegateFactoryV3',
    event: 'CreateVoteDelegate',
    ...nextPosition(),
    params: { usr: `0x${voteDelegate.slice(2, 4).repeat(19)}ff`, voteDelegate },
  });

describe('StakingEngine locks and frees', () => {
  it('keeps the running skyLocked total across Lock, Free and FreeNoFee', async (t) => {
    const indexer = createTestIndexer();
    const openEvent = open();
    await run(indexer, [openEvent, lock(100n, 7), lock(50n), free(30n), freeNoFee(20n)]);

    const urn = await indexer.StakingUrn.getOrThrow(URN_ID);
    t.expect(urn).toMatchObject({
      address: URN,
      owner: OWNER,
      index: 0n,
      skyLocked: 100n,
      usdsDebt: 0n,
      auctionsCount: 0n,
      // The urn keeps the block and transaction of its Open, not of later events.
      blockNumber: BigInt(openEvent.block.number),
      blockTimestamp: BigInt(openEvent.block.timestamp),
      transactionHash: openEvent.transaction.hash,
    });
    t.expect(urn.voteDelegate_id).toBeUndefined();
    t.expect(urn.reward_id).toBeUndefined();

    const opens = await indexer.StakingOpen.getAll();
    t.expect(opens).toHaveLength(1);
    t.expect(opens[0]).toMatchObject({ owner: OWNER, index: 0n, urn: URN, chainId: 1 });

    const locks = await indexer.StakingLock.getAll();
    t.expect(locks.map((l) => [l.urn_id, l.wad, l.ref]).sort(byValue)).toEqual([
      [URN_ID, 50n, 0],
      [URN_ID, 100n, 7],
    ]);

    const frees = await indexer.StakingFree.getAll();
    t.expect(frees).toHaveLength(1);
    t.expect(frees[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO, wad: 30n });

    const freesNoFee = await indexer.StakingFreeNoFee.getAll();
    t.expect(freesNoFee).toHaveLength(1);
    t.expect(freesNoFee[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO, wad: 20n });
  });

  it('accumulates across separate batches', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n)]);
    await run(indexer, [lock(25n)]);
    await run(indexer, [free(125n)]);

    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).skyLocked).toBe(0n);
    t.expect(await indexer.StakingLock.getAll()).toHaveLength(2);
  });

  it('records a zero-wad Lock and Free without moving the total', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), lock(0n), free(0n), freeNoFee(0n)]);

    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).skyLocked).toBe(100n);
    t.expect(await indexer.StakingLock.getAll()).toHaveLength(2);
    t.expect(await indexer.StakingFree.getAll()).toHaveLength(1);
    t.expect(await indexer.StakingFreeNoFee.getAll()).toHaveLength(1);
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

    t.expect(await indexer.StakingUrn.getOrThrow(`1-${URN}`)).toMatchObject({ owner: OWNER, index: 0n, skyLocked: 100n });
    t.expect(await indexer.StakingUrn.getOrThrow(`1-${URN_2}`)).toMatchObject({ owner: OWNER, index: 1n, skyLocked: 20n });
    t.expect(await indexer.StakingUrn.getOrThrow(`1-${OTHER_URN}`)).toMatchObject({
      owner: OTHER_OWNER,
      index: 0n,
      skyLocked: 3n,
    });
    t.expect(await indexer.UrnOwnerIndex.getAll()).toHaveLength(3);
  });
});

describe('StakingEngine draws and wipes', () => {
  it('keeps the running usdsDebt total and leaves skyLocked alone', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(1000n), draw(400n), draw(100n), wipe(150n)]);

    const urn = await indexer.StakingUrn.getOrThrow(URN_ID);
    t.expect(urn.usdsDebt).toBe(350n);
    t.expect(urn.skyLocked).toBe(1000n);

    const draws = await indexer.StakingDraw.getAll();
    t.expect(draws.map((d) => d.wad).sort(byValue)).toEqual([100n, 400n]);
    t.expect(draws[0]).toMatchObject({ urn_id: URN_ID, index: 0n, to: TO });

    const wipes = await indexer.StakingWipe.getAll();
    t.expect(wipes).toHaveLength(1);
    t.expect(wipes[0]).toMatchObject({ urn_id: URN_ID, index: 0n, wad: 150n });

    await run(indexer, [wipe(350n)]);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).usdsDebt).toBe(0n);
  });
});

describe('StakingEngine vote delegate selection', () => {
  it('moves the locked amount between delegates as the urn selects, re-selects and undelegates', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), createDelegate(DELEGATE_B), open(), lock(100n)]);
    const firstSelect = selectDelegate(DELEGATE_A);
    await run(indexer, [firstSelect]);

    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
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
      isStakingEngine: true,
      isLockstake: false,
      txnHash: firstSelect.transaction.hash,
    });

    // Locks and frees while delegated follow through to the delegate.
    await run(indexer, [lock(50n), free(10n), freeNoFee(15n)]);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).skyLocked).toBe(125n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 125n, delegators: 1 });
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_A_ID}-${OWNER}`)).amount).toBe(125n);

    // Switching delegate frees the whole balance from A and locks it on B.
    await run(indexer, [selectDelegate(DELEGATE_B)]);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_B_ID);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).toMatchObject({ totalDelegated: 125n, delegators: 1 });
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_A_ID}-${OWNER}`)).amount).toBe(0n);
    t.expect((await indexer.Delegation.getOrThrow(`${DELEGATE_B_ID}-${OWNER}`)).amount).toBe(125n);

    // Selecting the zero address undelegates.
    await run(indexer, [selectDelegate(ZERO_ADDRESS)]);
    const urn = await indexer.StakingUrn.getOrThrow(URN_ID);
    t.expect(urn.voteDelegate_id).toBeUndefined();
    t.expect(urn.skyLocked).toBe(125n);
    t.expect(await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).toMatchObject({ totalDelegated: 0n, delegators: 0 });

    // A lock after undelegating reaches no delegate.
    await run(indexer, [lock(5n)]);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).totalDelegated).toBe(0n);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_B_ID)).totalDelegated).toBe(0n);

    const selects = await indexer.StakingSelectVoteDelegate.getAll();
    t.expect(selects.map((s) => s.voteDelegate_id).sort(byValue)).toEqual([DELEGATE_A_ID, DELEGATE_B_ID, undefined]);
    t.expect(selects.every((s) => s.urn_id === URN_ID && s.index === 0n)).toBe(true);

    // select A (+100), lock (+50), free (-10), freeNoFee (-15), A->B (-125, +125), undelegate (-125)
    const amounts = (await indexer.DelegationHistory.getAll()).map((h) => h.amount).sort((a, b) => Number(a - b));
    t.expect(amounts).toEqual([-125n, -125n, -15n, -10n, 50n, 100n, 125n]);
  });

  it('writes no delegation when an empty urn selects a delegate, then counts the first lock', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), selectDelegate(DELEGATE_A)]);

    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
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

    const selects = await indexer.StakingSelectVoteDelegate.getAll();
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

    t.expect(await indexer.StakingSelectVoteDelegate.getAll()).toHaveLength(1);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).voteDelegate_id).toBe(DELEGATE_A_ID);
    t.expect((await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).totalDelegated).toBe(100n);
    t.expect(await indexer.Delegate.get(DELEGATE_B_ID)).toBeUndefined();
  });
});

describe('StakingEngine farm selection', () => {
  it('points the urn at the selected farm and records every selection', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), selectFarm(FARM_A, 12)]);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).reward_id).toBe(`1-${FARM_A}`);

    await run(indexer, [selectFarm(FARM_B), selectFarm(FARM_B)]);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).reward_id).toBe(`1-${FARM_B}`);

    const selects = await indexer.StakingSelectReward.getAll();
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

    t.expect(await indexer.StakingUrn.getOrThrow(URN_ID)).toMatchObject({
      skyLocked: 100n,
      voteDelegate_id: DELEGATE_A_ID,
      reward_id: `1-${FARM_A}`,
    });
  });

  it('toggles stakingEngineActive on AddFarm and DelFarm without touching the other Reward fields', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [addFarm(FARM_A)]);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_A}`)).toEqual({
      id: `1-${FARM_A}`,
      chainId: 1,
      address: FARM_A,
      totalSupplied: 0n,
      totalRewardsClaimed: 0n,
      lockstakeActive: false,
      stakingEngineActive: true,
    });

    indexer.Reward.set({
      id: `1-${FARM_B}`,
      chainId: 1,
      address: FARM_B,
      totalSupplied: 500n,
      totalRewardsClaimed: 7n,
      lockstakeActive: true,
      stakingEngineActive: false,
    });
    await run(indexer, [addFarm(FARM_B), delFarm(FARM_A)]);
    t.expect((await indexer.Reward.getOrThrow(`1-${FARM_A}`)).stakingEngineActive).toBe(false);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_B}`)).toMatchObject({
      totalSupplied: 500n,
      totalRewardsClaimed: 7n,
      lockstakeActive: true,
      stakingEngineActive: true,
    });

    await run(indexer, [delFarm(FARM_B)]);
    t.expect(await indexer.Reward.getOrThrow(`1-${FARM_B}`)).toMatchObject({
      lockstakeActive: true,
      stakingEngineActive: false,
    });
  });
});

describe('StakingEngine reward claims and liquidations', () => {
  it('records GetReward against the urn without changing it', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), selectFarm(FARM_A)]);
    const before = await indexer.StakingUrn.getOrThrow(URN_ID);
    await run(indexer, [getReward(FARM_A, 33n), getReward(FARM_A, 0n)]);

    const claims = await indexer.StakingGetReward.getAll();
    t.expect(claims.map((c) => c.amt).sort(byValue)).toEqual([0n, 33n]);
    t.expect(claims[0]).toMatchObject({ urn_id: URN_ID, index: 0n, reward: FARM_A, to: TO });
    t.expect(await indexer.StakingUrn.getOrThrow(URN_ID)).toEqual(before);
  });

  it('counts auctions on OnKick', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [open(), lock(100n), onKick(URN, 60n), onKick(URN, 40n)]);

    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).auctionsCount).toBe(2n);
    const kicks = await indexer.StakingOnKick.getAll();
    t.expect(kicks.map((k) => k.wad).sort(byValue)).toEqual([40n, 60n]);
    t.expect(kicks.every((k) => k.urn_id === URN_ID)).toBe(true);
  });

  it('creates a placeholder urn when OnKick names an urn that was never opened', async (t) => {
    const indexer = createTestIndexer();
    await run(indexer, [onKick(URN, 60n)]);

    t.expect(await indexer.StakingUrn.getOrThrow(URN_ID)).toMatchObject({
      address: URN,
      owner: ZERO_ADDRESS,
      skyLocked: 0n,
      auctionsCount: 1n,
    });
  });
});

// Suspected bug, see the PR description. On chain, onKick takes `wad` out of
// the urn's collateral and resets its delegate to the zero address without
// emitting Free or SelectVoteDelegate, so OnKick is the only signal.
// The setup runs and is checked outside the expected failures, and each
// it.fails holds one expectation, so a broken setup or a partial fix shows up.
describe('StakingEngine OnKick on a delegated urn (suspected bug)', () => {
  let indexer: Indexer;

  beforeAll(async () => {
    indexer = createTestIndexer();
    await run(indexer, [createDelegate(DELEGATE_A), open(), lock(100n), selectDelegate(DELEGATE_A)]);
    expect((await indexer.StakingUrn.getOrThrow(URN_ID)).skyLocked).toBe(100n);
    expect(await indexer.Delegate.getOrThrow(DELEGATE_A_ID)).toMatchObject({ totalDelegated: 100n, delegators: 1 });
    await run(indexer, [onKick(URN, 100n)]);
  });

  it('records the kick and counts the auction', async (t) => {
    t.expect(await indexer.StakingOnKick.getAll()).toHaveLength(1);
    t.expect((await indexer.StakingUrn.getOrThrow(URN_ID)).auctionsCount).toBe(1n);
  });

  it.fails('takes the kicked collateral out of the urn', async (t) => {
    const urn = await indexer.StakingUrn.getOrThrow(URN_ID);
    t.expect(urn.skyLocked).toBe(0n);
  });

  it.fails('clears the delegate of the urn', async (t) => {
    const urn = await indexer.StakingUrn.getOrThrow(URN_ID);
    t.expect(urn.voteDelegate_id).toBeUndefined();
  });

  it.fails('takes the kicked collateral away from the delegate', async (t) => {
    const delegate = await indexer.Delegate.getOrThrow(DELEGATE_A_ID);
    t.expect(delegate.totalDelegated).toBe(0n);
  });
});

describe('StakingEngine urns opened before the indexer started', () => {
  let restore = () => {};
  afterEach(() => restore());

  it('resolves the urn through the stubbed ownerUrns read and credits it', async (t) => {
    const indexer = createTestIndexer();
    const stub = await stubEffect(indexer, 'readOwnerUrnsEffect', () => URN);
    restore = stub.restore;

    const lockEvent = lock(100n);
    await run(indexer, [lockEvent, draw(40n)]);

    t.expect(await indexer.StakingUrn.getOrThrow(URN_ID)).toMatchObject({
      address: URN,
      // Nothing but Open sets the owner.
      owner: ZERO_ADDRESS,
      skyLocked: 100n,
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
    t.expect(await indexer.StakingUrn.getAll()).toHaveLength(0);
    t.expect(await indexer.StakingLock.getAll()).toHaveLength(0);
  });
});
