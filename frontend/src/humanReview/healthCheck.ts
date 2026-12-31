import { HumanPolicyClient } from './policyClient';
import { StockfishClient } from './stockfishClient';
import type { PolicySource } from './types';

export interface HealthSnapshot {
  crossOriginIsolated: boolean;
  stockfishUciok: boolean;
  policyProvider: PolicySource;
}

/** Lightweight startup probe: COOP/COEP isolation, Stockfish uciok, policy provider. */
export async function runHealthCheck(): Promise<HealthSnapshot> {
  const crossOriginIsolated =
    typeof globalThis !== 'undefined' &&
    (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated === true;

  const engine = new StockfishClient();
  const policy = new HumanPolicyClient();
  try {
    const enginePromise = engine
      .init()
      .then((res) => (res.uciok ? ('ok' as const) : ('fail' as const)))
      .catch(() => 'fail' as const);
    const policyPromise = policy
      .init(6000)
      .then((res) => res.provider)
      .catch(() => 'heuristic-fallback' as PolicySource);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), 9000);
    });
    const [engineResult, policyResult] = await Promise.all([
      Promise.race([enginePromise, timeout]),
      Promise.race([policyPromise, timeout]),
    ]);
    if (timer) clearTimeout(timer);

    return {
      crossOriginIsolated,
      stockfishUciok: engineResult === 'ok',
      policyProvider:
        policyResult === 'webgpu' ||
        policyResult === 'wasm' ||
        policyResult === 'heuristic-fallback'
          ? policyResult
          : 'heuristic-fallback',
    };
  } finally {
    engine.dispose();
    policy.dispose();
  }
}
