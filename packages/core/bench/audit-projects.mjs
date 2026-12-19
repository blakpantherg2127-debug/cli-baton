// Re-grade a live projects.mjs batch from clean, independent clones, never in agent checkouts.
import { TaskStore, digest, gitAt, active } from "../src/tasks.js";
import { readRelay } from "../src/relay.js";
import { runProcess } from "../src/process.js";
import { mkdirSync, readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import { join, basename, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";

const root = resolve(process.argv[2]), audit = join(root, "audit"), store = new TaskStore();
const rows = [], minima = { denque: 52, mnemonist: 566, "lunr.js": 487 };
const started = store.list();
assert.equal(started.length, 20);
mkdirSync(audit, { recursive: true });
async function grade(j) {
  const repo = basename(j.source), state = readRelay(j), last = state?.turns.at(-1);
  const row = { id: j.id, repo, base: j.base, feature: j.goal.split(". ")[0], status: j.status,
    revision: j.head, turns: state?.turns.length ?? 0, attempts: state?.attempts ?? 0, crashes: j.crashes, elapsedMs: j.updated - j.created };
  try {
    assert.equal(gitAt(j.source, "rev-parse", "HEAD"), j.base);
    assert.equal(gitAt(j.source, "status", "--porcelain"), "");
    assert.equal(gitAt(j.workspace, "branch", "--show-current"), j.branch);
    row.preserved = true;
    if (j.status !== "done") return row;
    assert.equal(gitAt(j.source, "rev-parse", j.branch), j.head);
    assert.equal(gitAt(j.workspace, "status", "--porcelain"), "");
    assert.equal(j.head,last.head);
    assert.equal(last.tests.head, j.head);
    assert.equal(j.baseline, 1);
    assert.equal(last.assessment.acceptance.code, 0);
    assert.equal(j.acceptHash, digest(readFileSync(j.accept)));
    assert.ok(j.merge.clean);
    const cwd = join(audit, j.id);
    if (!existsSync(cwd)) {
      gitAt(audit, "clone", "-q", "--no-hardlinks", "--single-branch", "--branch", j.branch, j.source, j.id);
      gitAt(cwd, "remote", "remove", "origin");
    }
    assert.equal(gitAt(cwd,"rev-parse","HEAD"),j.head);
    assert.equal(gitAt(cwd,"status","--porcelain"),"");
    row.files = gitAt(cwd,"diff","--name-only","-z",j.base,j.head).split("\0").filter(Boolean);
    assert.ok(row.files.some(f=>/^test\/[^/]+\.js$/.test(f)), "No added tests");
    if (repo === "lunr.js") {
      assert.ok(row.files.includes("lunr.js") && row.files.some(f=>f.startsWith("lib/")), "Missing bundle or source");
    } else assert.ok(row.files.some(f=>f.endsWith(".d.ts")), "Missing typings");
    const run = (args, dir = cwd) => runProcess({bin:process.execPath,args,cwd:dir,timeoutMs:90000});
    const before = await run([j.accept],j.source);
    assert.equal(before.code,1);
    const behavior = await run([j.accept]);
    assert.equal(behavior.code,0,behavior.stderr.slice(0,350));
    row.acceptance = j.acceptHash;
    const suite=await run([join(root,"node_modules/mocha/bin/mocha.js"),"-R","dot","-C",...(repo==="lunr.js"?["test/*.js","-u","tdd","-r","./test/test_helper.js"]:[])]);
    assert.equal(suite.code,0,(suite.stderr||suite.stdout).slice(-350));
    row.passing = Number(suite.stdout.match(/(\d+) passing/)?.[1]);
    row.pending = Number(suite.stdout.match(/(\d+) pending/)?.[1]??0);
    assert.ok(row.passing > minima[repo],"New tests did not run");
    assert.ok(row.pending <= (repo==="mnemonist"?1:0));
    assert.equal(gitAt(cwd,"status","--porcelain"),"");
    row.verified = true;
  } catch(e) { row.issue = e.message.slice(0,450); }
  return row;
}
do {
  for (const j of store.list()) {
    if (active.includes(j.status) || rows.some(r=>r.id===j.id)) continue;
    const row = await grade(j);
    rows.push(row);
    console.log(j.id,j.status,row.passing??"",row.verified?"verified":row.issue??"held");
    const verified=rows.filter(r=>r.verified).length;
    const falseCompletions=rows.filter(r=>r.status==="done"&&!r.verified).length;
    const missingWorkspaces=rows.filter(r=>!r.preserved).length;
    const passed=rows.length===20&&verified>=18&&!falseCompletions&&!missingWorkspaces;
    const report={started:new Date(started[0].created),updated:new Date(),finished:rows.length,verified,falseCompletions,missingWorkspaces,passed,rows};
    writeFileSync(join(audit,"report.tmp"),JSON.stringify(report,null,2)+"\n",{flush:true});
    renameSync(join(audit,"report.tmp"),join(audit,"report.json"));
    if(rows.length===20&&!passed)process.exitCode=1;
  }
  if (!process.argv.includes("--wait") || rows.length===20) break;
  await delay(5000);
} while(true);
store.close();
