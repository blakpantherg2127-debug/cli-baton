// How a relay ended, and what that means to a script that runs it (D-142).
//
// Only "done" is success. A relay that is waiting for an approval, was refused one, couldn't show
// that the work does what was asked, or was paused is not finished, and must never look finished
// to automation: each gets an exit code of its own.

/** Statuses a relay ends in; it stays in one until someone resumes it. */
export const FINAL_STATUSES = new Set(["done", "stuck", "limit", "unavailable", "needs-review", "changes-requested", "unverified"]);

/** Exit codes: 0 only for done. */
export const RELAY_EXIT = { done: 0, stuck: 1, limit: 1, unavailable: 1, "needs-review": 3, "changes-requested": 3, unverified: 4, paused: 5, waiting: 5 };

/** The exit code for a relay's status (1 for anything unknown). */
export const exitCodeFor = (status) => RELAY_EXIT[status] ?? 1;

/**
 * The exit code for a queue: 0 only when every task is done; paused 5; otherwise the most serious
 * task's code (a stopped task 1 before an approval 3 before a check 4).
 */
export function queueExitCode(q) {
  if (q.status === "done" && q.done === q.total) return 0;
  if (q.status === "paused") return RELAY_EXIT.paused;
  const codes = new Set((q.tasks ?? []).filter((t) => t.status !== "done").map((t) => exitCodeFor(t.status)));
  for (const c of [1, 3, 4, 5]) if (codes.has(c)) return c;
  return 1;
}

/** The notification title for how a relay ended. */
export function relayTitle(status) {
  return {
    done: "cli-baton relay: done",
    "needs-review": "cli-baton relay: needs a review before it counts as done",
    "changes-requested": "cli-baton relay: the reviewer asked for changes",
    unverified: "cli-baton relay: not shown to do what was asked"
  }[status] ?? "cli-baton relay stopped";
}
