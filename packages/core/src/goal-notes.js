// Review notes the goal already explains. A goal that asks for a release expects the version to
// change; one about CI expects workflow files to change. Telling the reviewer so again is noise:
// on the last 100 commits of four real projects, the manifest note fired on 21% to 24% of commits
// (nearly all releases) and the CI note on 45% of gyp-next's (workflow updates), and each commit's
// own message already said so (D-131, D-132). Only notes about a kind of change a goal can name
// are dropped; notes about how the work was done (a silenced linter, a skipped test) never are.

const EXPLAINS = {
  manifestChanges: /\bv?\d+\.\d+\.\d+\b|\b(release[sd]?|version(ed|s)?|bump(ed|s)?|publish(ed|ing)?|licen[cs]e|engines?|entry ?points?|exports?|package name|rename the package|requires-python|go\.mod)\b/i,
  // "Run tests on Go 1.19", "Update tested Go versions": the test matrix, which lives in CI (D-140).
  ciChanges: /\b(ci|workflows?|github actions?|actions|pipelines?|travis|circleci|gitlab-ci|appveyor|azure pipelines|buildkite)\b|\btest(s|ed|ing)? (on|for|against|with) (go|python|pypy|node(\.js)?|ruby|php|rust)\s*v?\d|\btested (go|python|node(\.js)?|ruby|php|rust) versions\b|\btest (matrix|envs?|environments?)\b/i,
  dependencies: /\b(dependenc(y|ies)|deps|upgrade[sd]?|bump(ed|s)?|install(ed|s)?|update[sd]? (the )?(package|librar)|add (the |a )?(package|library|module))\b/i,
  // "Add a remove() method" asks for no deletion: the verb can't follow "a" or "the", and it has
  // to come with what goes.
  deleted: /(?<!\b(a|an|the) )\b(remov|delet|drop|get rid of|clean|prun)\w*\b[^.]{0,40}\b(files?|folders?|director(y|ies)|configs?|configuration|scripts?|docs?|travis|appveyor|lock ?files?|package-lock|unused|old|dead|legacy|obsolete|deprecated)\b/i,
  removedNames: /\brenam\w*\b|(?<!\b(a|an|the) )\b(remov|delet|drop|deprecat)\w*\b[^.]{0,40}\b(functions?|methods?|class(es)?|api|exports?|names?|aliases?|unused|old|dead|legacy|obsolete|deprecated|support)\b/i,
  whitespaceOnly: /\b(format(s|ted|ting)?|whitespace|indent(ation)?|prettier|black|gofmt|rustfmt|reformat|lint(s|ed|ing)?|style)\b/i,
  envReads: /\b(environment variables?|env vars?|env(ironment)?|settings?|configurable|config(ure|uration)?)\b/i,
};

/** Whether the goal already names the kind of change a note is about, so the note adds nothing. */
export function explainedByGoal(key, goal) {
  return Boolean(goal && EXPLAINS[key]?.test(goal));
}

/** The note kinds a goal can explain. */
export const EXPLAINABLE = Object.keys(EXPLAINS);
