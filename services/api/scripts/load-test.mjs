#!/usr/bin/env node
/**
 * Yamu API concurrent load & auth-guard stress benchmark.
 * Usage:
 *   API_URL=http://127.0.0.1:3000 CONCURRENCY=50 ROUNDS=3 node scripts/load-test.mjs
 */
const baseUrl = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
const concurrency = Math.max(1, Number(process.env.CONCURRENCY ?? 50));
const rounds = Math.max(1, Number(process.env.ROUNDS ?? 3));

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(1));
}

async function bench(label, path, expectedStatus) {
  const durations = [];
  let ok = 0;
  let unexpected = 0;
  const started = performance.now();

  for (let r = 0; r < rounds; r++) {
    const batch = Array.from({ length: concurrency }, async () => {
      const t0 = performance.now();
      try {
        const res = await fetch(baseUrl + path, { signal: AbortSignal.timeout(8000) });
        await res.text();
        durations.push(performance.now() - t0);
        if (res.status === expectedStatus) ok++;
        else unexpected++;
      } catch {
        durations.push(performance.now() - t0);
        unexpected++;
      }
    });
    await Promise.all(batch);
  }

  const elapsedSec = (performance.now() - started) / 1000;
  durations.sort((a, b) => a - b);
  const total = concurrency * rounds;
  const rps = Number((total / Math.max(elapsedSec, 0.001)).toFixed(1));
  const summary = {
    label,
    total,
    ok,
    unexpected,
    rps,
    p50Ms: percentile(durations, 50),
    p95Ms: percentile(durations, 95),
    p99Ms: percentile(durations, 99),
  };
  console.log(JSON.stringify(summary));
  if (unexpected > 0) {
    throw new Error(`${label}: ${unexpected}/${total} requests did not return HTTP ${expectedStatus}`);
  }
  return summary;
}

await bench('health_live', '/health', 200);
await bench('health_ready_db', '/health/ready', 200);
await bench('auth_guard_reject', '/v1/me', 401);
console.log('LOAD_TEST_PASS');
