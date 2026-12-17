// Tests the work adds that reach the internet: a request to an `http(s)://` address that isn't this
// machine (`fetch("https://…")`, `axios.get(`, `requests.get(`, `http.Get(`, `urlopen(`). Such a
// test passes here and fails on a machine without network, behind a proxy, in CI with no egress or
// when the site is down or changes. Named in the summary for review, not refused: some projects
// keep such tests on purpose (D-128).

import { addedLines } from "./suppressions.js";
import { TEST_FILE } from "./test-sleeps.js";

const CALL = /(^|[^\w$.])(fetch|got|request|urlopen|urlretrieve)\s*\(|\b(axios|superagent|needle|undici|requests|httpx|session|client|http|https|urllib\.request|aiohttp|net)\.(get|post|put|patch|delete|head|request|fetch|Get|Post|Head|Dial|urlopen)\s*\(|\bhttp\.NewRequest\s*\(|\bnew\s+WebSocket\s*\(/;
const REMOTE = /(['"`])(https?|wss?):\/\/(?!(localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|[\w.-]+\.(test|invalid|localhost|local|internal))([:/'"`]|$))[^'"`\s]+/;
const SKIP = /(^|\/)(node_modules|vendor|fixtures?|testdata|__snapshots__|cassettes)\/|\.(md|txt|json|lock|map|snap|ya?ml)$|\.min\.js$|(^|\/)(mocha|chai|jasmine|qunit|sinon|jquery)[^/]*\.js$/;

/** The lines the work adds in tests that request an address on the internet: [{ file, line, text }]. */
export async function addedNetworkTests(cwd, from, to = "HEAD", { signal } = {}) {
  return (await addedLines(cwd, from, to, { signal, skip: SKIP }))
    .filter((l) => TEST_FILE.test(l.file) && CALL.test(l.text) && REMOTE.test(l.text) && !/^\s*(\/\/|#|\*)/.test(l.text))
    .map((l) => ({ ...l, text: l.text.trim().slice(0, 100) }));
}

/** "test/a.js:12 `await fetch("https://…")`", for the summary. */
export function describeNetworkTests(list, max = 5) {
  return list.slice(0, max).map((s) => `${s.file}:${s.line} \`${s.text.replace(/`/g, "'")}\``).join(", ") + (list.length > max ? `, and ${list.length - max} more` : "");
}
