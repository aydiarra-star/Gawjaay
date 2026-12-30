export type ProbeOptions = {
  timeoutMs?: number;
  onError?: (error: unknown) => void;
  onTimeout?: () => void;
};

/**
 * Neon peut suspendre son compute après une période d'inactivité. Son réveil
 * peut dépasser deux secondes : une sonde trop courte signalerait alors une
 * fausse indisponibilité pendant que PostgreSQL démarre.
 */
export const DEFAULT_PROBE_TIMEOUT_MS = 10_000;

/**
 * Builds a bounded, single-flight health probe.
 *
 * A timed-out database query is not cancelled by Promise.race. Keep its promise
 * registered until it settles so subsequent health requests reuse it instead
 * of opening an unbounded number of concurrent connections.
 */
export function createSingleFlightProbe(
  query: () => Promise<unknown>,
  options: ProbeOptions = {},
): () => Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  let inFlight: { promise: Promise<boolean>; timedOut: boolean } | undefined;

  return async () => {
    if (!inFlight) {
      const current: { promise: Promise<boolean>; timedOut: boolean } = {
        promise: Promise.resolve(false),
        timedOut: false,
      };
      current.promise = Promise.resolve()
        .then(query)
        .then(() => true)
        .catch((error: unknown) => {
          options.onError?.(error);
          return false;
        })
        .finally(() => {
          if (inFlight === current) inFlight = undefined;
        });
      inFlight = current;
    }

    const current = inFlight;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        if (!current.timedOut) {
          current.timedOut = true;
          options.onTimeout?.();
        }
        resolve(false);
      }, timeoutMs);
    });

    try {
      return await Promise.race([current.promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };
}
