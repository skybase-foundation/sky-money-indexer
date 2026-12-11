import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import type { createTestIndexer } from 'envio';

type ContractCalls = typeof import('../../src/helpers/contractCalls');
type EffectInputs = {
  readOwnerUrnsEffect: { chainId: number; engineAddress: string; owner: string; index: bigint; blockNumber: bigint };
  readMkrSkyRateEffect: { chainId: number; mkrSkyAddress: string };
  readCurvePoolCoinEffect: { chainId: number; poolAddress: string; index: bigint };
};
type TestIndexer = ReturnType<typeof createTestIndexer>;

// Envio loads the handler files with Node's own loader, not through Vitest, so
// vi.mock never reaches the copy of contractCalls.ts that the handlers use.
// native-import.cjs imports that same copy (same file URL, same loader).
const nativeImport = createRequire(import.meta.url)('./native-import.cjs') as (url: string) => Promise<unknown>;

/**
 * Replace the body of an on-chain read so that no test reaches an RPC.
 * Returns the inputs the stub was called with, and a function that puts the
 * real handler back.
 */
export async function stubEffect<Name extends keyof EffectInputs>(
  indexer: TestIndexer,
  name: Name,
  stub: (input: EffectInputs[Name]) => unknown,
): Promise<{ calls: EffectInputs[Name][]; restore: () => void }> {
  // Handlers (and so contractCalls.ts) are only loaded by the first process().
  await indexer.process({ chains: { 1: { simulate: [] } } });
  const url = pathToFileURL(path.resolve(process.cwd(), 'src/helpers/contractCalls.ts')).toString();
  const contractCalls = (await nativeImport(url)) as ContractCalls;
  const effect = contractCalls[name] as unknown as {
    handler: (args: { input: EffectInputs[Name] }) => Promise<unknown>;
  };
  const original = effect.handler;
  const calls: EffectInputs[Name][] = [];
  // Not an async function, so a stub that throws rejects like a failed read.
  effect.handler = ({ input }) => {
    calls.push(input);
    return new Promise((resolve) => resolve(stub(input)));
  };
  return {
    calls,
    restore: () => {
      effect.handler = original;
    },
  };
}

let sequence = 0;

/**
 * A distinct, increasing block, timestamp and transaction hash for each
 * simulated event, so entity ids never collide across process() calls.
 */
export function nextPosition() {
  sequence += 1;
  return {
    block: { number: 22_900_000 + sequence, timestamp: 1_750_000_000 + sequence },
    transaction: { hash: `0x${sequence.toString(16).padStart(64, '0')}` },
  };
}
