import { describe, it } from 'vitest';
import { createTestIndexer } from 'envio';

const OWNER = '0x912ffb0035be799c6257295523975acbb79cd81b';
const INDEX = 0n;
const URN = '0x9aead4b882c02a8061255f20b2a97cead969f020';
const WAD = 19110672737832155886803n;
const DELEGATE_OWNER = '0x3333333333333333333333333333333333333333';
const DELEGATE_CONTRACT = '0x4444444444444444444444444444444444444444';
const DELEGATE_ID = `1-${DELEGATE_CONTRACT}`;
const BLOCK = 22_900_000;

const STAKING_ENGINE = '0xce01c90de7fd1bcfa39e237fe6d8d9f569e8a6a3';
const LOCKSTAKE_ENGINE = '0x2b16c07d5fd5cc701a0a871eae2aad6da5fc8f12';

// Each engine builds its own events, so every item keeps a single
// contract/event pair. Picking `contract` and `event` separately off a union
// of engines loses that pairing and does not type-check against `simulate`.
const ENGINES = [
  {
    contract: 'StakingEngine',
    open: (block: number) =>
      ({
        contract: 'StakingEngine',
        event: 'StakingOpen',
        srcAddress: STAKING_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, urn: URN },
      }) as const,
    lock: (block: number) =>
      ({
        contract: 'StakingEngine',
        event: 'StakingLock',
        srcAddress: STAKING_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, wad: WAD, ref: 0n },
      }) as const,
    select: (block: number) =>
      ({
        contract: 'StakingEngine',
        event: 'StakingSelectVoteDelegate',
        srcAddress: STAKING_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, voteDelegate: DELEGATE_CONTRACT },
      }) as const,
  },
  {
    contract: 'LockstakeEngine',
    open: (block: number) =>
      ({
        contract: 'LockstakeEngine',
        event: 'SealOpen',
        srcAddress: LOCKSTAKE_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, urn: URN },
      }) as const,
    lock: (block: number) =>
      ({
        contract: 'LockstakeEngine',
        event: 'SealLock',
        srcAddress: LOCKSTAKE_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, wad: WAD, ref: 0n },
      }) as const,
    select: (block: number) =>
      ({
        contract: 'LockstakeEngine',
        event: 'SealSelectVoteDelegate',
        srcAddress: LOCKSTAKE_ENGINE,
        block: { number: block },
        params: { owner: OWNER, index: INDEX, voteDelegate: DELEGATE_CONTRACT },
      }) as const,
  },
];

describe.each(ENGINES)('$contract SelectVoteDelegate', (engine) => {
  it('leaves the delegate unchanged when the current delegate is selected again', async (t) => {
    const indexer = createTestIndexer();
    await indexer.process({
      chains: {
        1: {
          simulate: [
            {
              contract: 'DelegateFactoryV3',
              event: 'CreateVoteDelegate',
              block: { number: BLOCK },
              params: { usr: DELEGATE_OWNER, voteDelegate: DELEGATE_CONTRACT },
            },
            engine.open(BLOCK + 1),
            engine.lock(BLOCK + 1),
            engine.select(BLOCK + 2),
          ],
        },
      },
    });

    const before = await indexer.Delegate.getOrThrow(DELEGATE_ID);
    t.expect(before.totalDelegated).toBeGreaterThan(0n);
    t.expect(before.delegators).toBe(1);
    const historyBefore = await indexer.DelegationHistory.getAll();

    await indexer.process({
      chains: { 1: { simulate: [engine.select(BLOCK + 3), engine.select(BLOCK + 4)] } },
    });

    const after = await indexer.Delegate.getOrThrow(DELEGATE_ID);
    t.expect(after.totalDelegated).toBe(before.totalDelegated);
    t.expect(after.delegators).toBe(1);
    t.expect(await indexer.DelegationHistory.getAll()).toHaveLength(historyBefore.length);

    const delegations = (await indexer.Delegation.getAll()).filter((d) => d.delegate_id === DELEGATE_ID);
    t.expect(delegations.reduce((sum, d) => sum + d.amount, 0n)).toBe(after.totalDelegated);
  });
});
