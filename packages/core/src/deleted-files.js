// Files the work deletes outside its tests. Deleting a test is caught by the test count, but
// a README, a licence, a config file or a module nothing imports can go without any check
// noticing. Removing files is often the task, so they are named in the summary for review, not
// refused (D-116). A file renamed (git sees it as moved, its content mostly the same) is a move,
// not a deletion, and isn't listed (D-135).

import { runProcess } from "./process.js";
import { OUTPUT_DIRS } from "./build-output.js";

const TESTS = /(^|\/)(tests?|__tests__|spec|specs|testdata|fixtures?|__snapshots__)\//;

/** The files deleted between two revisions, outside tests and output folders: [path]. */
export async function deletedFiles(cwd, from, to = "HEAD", { signal } = {}) {
  const r = await runProcess({ bin: "git", args: ["diff", "--name-only", "-M", "--diff-filter=D", "-z", from, to], cwd, timeoutMs: 30000, signal }).catch(() => null);
  if (r?.code !== 0) return [];
  return String(r.stdout).split("\0").filter(Boolean).filter((f) => !TESTS.test(f) && !f.split("/").slice(0, -1).some((p) => OUTPUT_DIRS.has(p)));
}

/** "CHANGELOG.md, docs/old.md, and 3 more", for the summary. */
export function describeDeleted(list, max = 5) {
  return list.slice(0, max).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
