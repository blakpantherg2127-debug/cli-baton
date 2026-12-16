export function createQueue({ concurrency = 1, now = Date.now, retries = 0, backoffMs = 100 } = {}) {
  const jobs = new Map();
  const listeners = {};
  let seq = 0, order = 0, running = 0;
  const emit = (ev, data) => (listeners[ev] ?? []).forEach((fn) => fn(data));
  const ready = () => [...jobs.values()].filter((j) => j.status === "queued" && j.notBefore <= now())
    .sort((a, b) => b.priority - a.priority || a.order - b.order);
  async function run(j) {
    j.status = "running"; running++; j.attempt++;
    emit("start", { id: j.id, name: j.name, attempt: j.attempt });
    try {
      j.result = await j.handler();
      j.status = "done";
      emit("done", { id: j.id, name: j.name, attempt: j.attempt, result: j.result });
    } catch (error) {
      j.error = error;
      if (j.attempt <= retries) {
        j.status = "queued";
        j.notBefore = now() + backoffMs * 2 ** (j.attempt - 1);
        j.order = order++; // behind others of the same priority
        emit("retry", { id: j.id, name: j.name, attempt: j.attempt, error });
      } else {
        j.status = "failed";
        emit("failed", { id: j.id, name: j.name, attempt: j.attempt, error });
      }
    } finally { running--; }
  }
  return {
    add(name, handler, { priority = 0, key } = {}) {
      if (key !== undefined) for (const j of jobs.values()) if (j.key === key && (j.status === "queued" || j.status === "running")) return j.id;
      const id = String(++seq);
      jobs.set(id, { id, name, handler, priority, key, order: order++, status: "queued", attempt: 0, notBefore: -Infinity });
      return id;
    },
    tick() {
      const start = ready().slice(0, Math.max(0, concurrency - running));
      return Promise.all(start.map(run)).then(() => {});
    },
    status: (id) => jobs.get(id)?.status,
    result: (id) => (jobs.get(id)?.status === "done" ? jobs.get(id).result : undefined),
    error: (id) => (jobs.get(id)?.status === "failed" ? jobs.get(id).error : undefined),
    cancel(id) { const j = jobs.get(id); if (j?.status !== "queued") return false; j.status = "cancelled"; return true; },
    on(ev, fn) { (listeners[ev] ??= []).push(fn); }
  };
}
