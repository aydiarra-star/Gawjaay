import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSingleFlightProbe, DEFAULT_PROBE_TIMEOUT_MS } from '../src/lib/single-flight-probe.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('createSingleFlightProbe', () => {
  it('shares one in-flight database query across concurrent health checks', async () => {
    let finish!: () => void;
    const query = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    const probe = createSingleFlightProbe(query, { timeoutMs: 100 });

    const first = probe();
    const second = probe();
    await Promise.resolve();

    expect(query).toHaveBeenCalledTimes(1);
    finish();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it('allows a Neon cold-start query to complete after two seconds', async () => {
    vi.useFakeTimers();
    const query = vi.fn(() => new Promise<void>((resolve) => setTimeout(resolve, 2500)));
    const probe = createSingleFlightProbe(query);

    expect(DEFAULT_PROBE_TIMEOUT_MS).toBe(10_000);
    const result = probe();
    await vi.advanceTimersByTimeAsync(2500);

    await expect(result).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('does not start overlapping queries after a probe times out', async () => {
    let finish!: () => void;
    const query = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce(undefined);
    const onTimeout = vi.fn();
    const probe = createSingleFlightProbe(query, { timeoutMs: 10, onTimeout });

    await expect(probe()).resolves.toBe(false);
    await expect(probe()).resolves.toBe(false);
    expect(query).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);

    finish();
    // Allow the tracked promise's finally handler to release the in-flight slot.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await expect(probe()).resolves.toBe(true);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it('returns false and reports a sanitized failure through its callback', async () => {
    const failure = new Error('database unavailable');
    const onError = vi.fn();
    const probe = createSingleFlightProbe(() => Promise.reject(failure), {
      timeoutMs: 100,
      onError,
    });

    await expect(probe()).resolves.toBe(false);
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
