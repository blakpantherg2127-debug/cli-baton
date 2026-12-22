// D-201: pull requests write changes/<name>.md instead of editing CHANGELOG.md and DECISIONS.md, and
// scripts/fold-changes.mjs folds them in, decisions in D-number order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../../../scripts/fold-changes.mjs", import.meta.url));
const { foldChanges, pendingChanges } = await import(pathToFileURL(SCRIPT).href);

function repo() {
  const root = mkdtempSync(join(tmpdir(), "fold-"));
  mkdirSync(join(root, "docs")); mkdirSync(join(root, "changes"));
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n\n## 0.2.0 (not yet published)\n\n### cli-baton\n- **Old entry**.\n");
  writeFileSync(join(root, "docs", "DECISIONS.md"), "# Decisions\n\n- **D-200 Last one.** Text.\n");
  writeFileSync(join(root, "changes", "README.md"), "how to\n");
  writeFileSync(join(root, "changes", "D-203.md"), "- **Third** (D-203): c.\r\n\r\n## Decision\r\n- **D-203 Third.** Why c.\r\n");
  writeFileSync(join(root, "changes", "D-201.md"), "- **First** (D-201): a.\n\n## Decision\n- **D-201 First.** Why a.\n  More of a.\n");
  writeFileSync(join(root, "changes", "quickstart.md"), "- **Quickstart page**: b.\n");
  return root;
}

test("fold: changelog lines go to the newest section, decisions to the end in D order, files deleted", () => {
  const root = repo();
  assert.equal(pendingChanges(root).length, 3);
  const r = foldChanges(root);
  assert.deepEqual(r, { folded: ["D-201.md", "D-203.md", "quickstart.md"], lines: 3, decisions: 2 });
  const cl = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.match(cl, /### cli-baton\n- \*\*First\*\* \(D-201\): a\.\n- \*\*Third\*\* \(D-203\): c\.\n- \*\*Quickstart page\*\*: b\.\n- \*\*Old entry\*\*\./);
  const d = readFileSync(join(root, "docs", "DECISIONS.md"), "utf8");
  assert.ok(d.indexOf("D-200 Last") < d.indexOf("D-201 First") && d.indexOf("D-201 First") < d.indexOf("D-203 Third"));
  assert.match(d, /- \*\*D-201 First\.\*\* Why a\.\n  More of a\.\n/);
  assert.deepEqual(readdirSync(join(root, "changes")), ["README.md"], "the README stays");
});

test("fold --check changes nothing; nothing pending is fine", () => {
  const root = repo();
  const before = readFileSync(join(root, "CHANGELOG.md"), "utf8");
  assert.equal(foldChanges(root, { check: true }).folded.length, 3);
  assert.equal(readFileSync(join(root, "CHANGELOG.md"), "utf8"), before);
  assert.ok(existsSync(join(root, "changes", "D-201.md")));
  foldChanges(root);
  assert.deepEqual(foldChanges(root), { folded: [] });
});
