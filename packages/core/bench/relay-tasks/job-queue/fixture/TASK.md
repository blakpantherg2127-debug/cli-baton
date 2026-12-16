# Job queue

Implement `createQueue({ concurrency = 1, now = Date.now, retries = 0, backoffMs = 100 })` in
`src/queue.js`. It runs async handlers. Time comes only from `now()`, and nothing runs until
`tick()` is called, so it is fully testable without timers.

The queue object has:

1. `add(name, handler, { priority = 0, key } = {})` returns a job id (`"1"`, `"2"`, … in order).
   Higher `priority` runs first; equal priorities run in the order added.
2. `tick()` starts as many ready jobs as `concurrency` allows and returns a promise that settles
   when the jobs it started have finished (success or failure). A job is *ready* when its
   `notBefore` time (see 4) is `<= now()`.
3. `status(id)` is `"queued"`, `"running"`, `"done"`, `"failed"` or `"cancelled"`. `result(id)` is
   the handler's resolved value for a done job, otherwise `undefined`.
4. **Retries:** when a handler throws and the job has retries left (the queue's `retries`), the
   job goes back to `"queued"` with `notBefore = now() + backoffMs * 2 ** (attempt - 1)`, where
   `attempt` is how many times it has failed. With none left it becomes `"failed"`, and
   `error(id)` returns the last error.
5. **De-duplication:** `add` with a `key` that belongs to a job that is queued or running returns
   that job's id and adds nothing.
6. `cancel(id)` cancels a queued job (`true`); a job in any other state isn't changed (`false`).
7. **Events:** `on(event, fn)` for `"start"`, `"done"`, `"retry"` and `"failed"`. Each listener
   gets `{ id, name, attempt }` (`attempt` counts from 1), plus `result` for `"done"` and `error`
   for `"retry"` / `"failed"`.
