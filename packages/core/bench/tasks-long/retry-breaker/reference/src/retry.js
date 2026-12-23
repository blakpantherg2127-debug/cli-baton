export async function retry(fn, { attempts = 3, baseMs = 100, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onRetry } = {}) {
  for (let i = 1; ; i++) {
    try { return await fn(); } catch (e) {
      if (i >= attempts || (e?.status >= 400 && e.status < 500 && e.status !== 429)) throw e;
      const ms = Math.min(baseMs * 2 ** (i - 1), 10000);
      onRetry?.(i, ms); await sleep(ms);
    }
  }
}
