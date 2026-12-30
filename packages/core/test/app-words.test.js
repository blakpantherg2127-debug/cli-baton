// The words the app shows are for someone who has never seen cli-baton or git (D-368): no "relay", no "baton", and
// "branch" only in the parts written for people who use git (Review's details and "Do it by hand instead").
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const FILES = ["app/app.js", "src/app-view.js", "src/question.js", "src/notify-setup.js", "src/notify-app.js", "src/notify.js"];
/** The sentences a file shows: quoted text with a space in it, outside comments. */
function sentences(file) {
  const code = readFileSync(new URL(`../${file}`, import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...code.matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2]).filter((s) => / [a-z]/i.test(s) && !/^[./#]|=>|\bconst\b|\?\?|\n/.test(s));
}

test("the app's own words say task and work, not relay or baton", () => {
  for (const f of FILES) for (const s of sentences(f)) {
    assert.doesNotMatch(s.replace(/cli-baton/g, ""), /\brelays?\b|\bbaton\b/i, `${f}: "${s}"`);
  }
});

test("branch shows only where it is for people who use git", () => {
  for (const f of ["app/app.js", "src/app-view.js"]) for (const s of sentences(f)) {
    if (/\bbranch/i.test(s)) assert.match(s, /^(?:Branch |\$\{| from )|git -C|Go to \$\{into\}|Keep the work, in|data-keep|checked\||byhand\|/, `${f}: "${s}"`);
  }
});

test("one name for another agent finishing a task at a limit", () => {
  const view = readFileSync(new URL("../src/app-view.js", import.meta.url), "utf8");
  assert.match(view, /label: "Finish it by itself at a limit"/);
  assert.doesNotMatch(view, /Take over by itself/);
});
