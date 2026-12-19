import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { TaskStore, gitAt, describe, digest, alive } from "../src/tasks.js";
import { runTask, reserveBudget, inspectDiff, mergeCheck } from "../src/task-runner.js";
import { createGateway } from "../src/gateway.js";
import { loginItem } from "../src/autostart.js";
import { readRelay } from "../src/relay.js";

const cli = fileURLToPath(new URL("../bin/cli-baton.js", import.meta.url));
const write = (dir, name, body) => writeFileSync(join(dir, name), body);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "baton-tasks-")), source = join(dir, "project with spaces");
  mkdirSync(source);
  const old = process.env.CLIBATON_WORKTREES;
  process.env.CLIBATON_WORKTREES = join(dir, "worktrees");
  const git = (...args) => gitAt(source, ...args);
  git("init","-q","-b","main");
  git("config","user.name","Test"); git("config","user.email","test@example.invalid");
  write(source, "value.txt", "base");
  write(source, "behavior.test.cjs", "const assert=require('node:assert'); assert.ok(1);\n");
  write(source, "package.json", JSON.stringify({scripts:{test:"node behavior.test.cjs"}}));
  git("add","-A"); git("commit","-qm","base");
  const accept = join(dir, "accept.mjs");
  writeFileSync(accept, 'import fs from "node:fs"; if(fs.readFileSync("value.txt","utf8").trim()!=="ok") process.exit(1);');
  const home = join(dir, "state"), store = new TaskStore(home);
  const add = opts => store.add({ goal: "fix it", verify: "node behavior.test.cjs", on: ["writer"], accept, ...opts }, source);
  t.after(() => { store.close(); if (old) process.env.CLIBATON_WORKTREES = old; else delete process.env.CLIBATON_WORKTREES; });
  return { dir, source, git, store, add, home, accept };
}
function run(j, action, extra = {}) {
  const adapter = { id: "writer", kind: "cli", capabilities: () => ({ agentMode: true, cost: { billing: "subscription" } }),
    invoke: async req => ({ text: await action(req) ?? "edited", usage: { input: 1, output: 1 } }) };
  return runTask(j, { patch: props => Object.assign(j, props), signal: new AbortController().signal,
    gateway: opts => createGateway({ ...opts, adapters: [adapter], detect: false, sharedStateDir: false,
      config: { targets: { writer: { adapter: "writer" } } } }), ...extra });
}
async function until(fn, ms = 120000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const value = fn(); if (value) return value; await delay(150); }
  assert.fail("Timed out awaiting worker state");
}

test("durable FIFO with exclusive claims, bounded crash recovery, orphan exclusion and controls", t => {
  const { store, home, add } = fixture(t);
  assert.throws(() => add({ maxHours: NaN }), /limit/);
  assert.throws(() => add({ goal: "" }), /goal/);
  assert.throws(() => add({ verify: "" }), /verify/);
  const a=add(), b=add(), other=new TaskStore(home);
  t.after(()=>other.close());
  assert.ok(store.takeSupervisor());assert.equal(other.takeSupervisor(),false);store.release();
  const first=other.claimNext(1);
  assert.equal(first.id,a.id);
  assert.equal(store.claimNext(1),undefined);
  assert.throws(()=>store.change(a.id, "wrong", ()=>{}),/ownership/);
  store.change(a.id,first.claim,j=>{j.pid=null;j.children=[process.pid];});
  assert.equal(store.claimNext(1),undefined);
  store.change(a.id,first.claim,j=>{j.children=[];});
  const again=store.claimNext(1);
  assert.notEqual(again.claim, first.claim);assert.equal(again.crashes,1);
  assert.equal(other.control(a.id,"pause").request,"paused");
  store.change(a.id, again.claim, j=>{j.pid=null;});
  assert.equal(store.claimNext(1).id,b.id);
  assert.equal(other.get(a.id).status,"paused");
  assert.throws(()=>store.control(a.id,"resume",{maxTurns:1}),/extension/);
  assert.equal(store.control(a.id,"resume",{maxTurns:40}).maxTurns,40);
  assert.equal(store.control(a.id,"redirect",{prompt:"fix edge cases"}).corrections[0],"fix edge cases");
  assert.equal(store.control(a.id,"cancel").status,"cancelled");
  assert.throws(()=>store.control(a.id,"resume"),/closed/);
  assert.equal(describe(store,other.get(a.id)).claim,undefined);
  assert.throws(()=>store.get("absent"),/Unknown/);
  assert.ok(store.events(a.id).length>=5);
  assert.equal(alive(-1),false);
});
test("tasks isolate staged, unstaged and untracked files, independently evaluate behavior and detect later merge conflicts", async t => {
  const { add, git, source }=fixture(t);
  const j=add();
  write(source,"value.txt","staged");git("add","value.txt");write(source,"value.txt","unstaged");write(source,"scratch","untouched");
  const before=git("status","--porcelain");
  let edits=0;
  const r=await run(j,req=>{
    assert.notEqual(req.cwd,source);assert.ok(!existsSync(join(req.cwd,"scratch")));
    if(++edits===1) write(req.cwd,"other.txt","decoy");
    else {assert.match(req.prompt,/Acceptance failed/);write(req.cwd,"value.txt","ok");}
  });
  assert.equal(r.status,"done",r.summary);assert.equal(edits,2);
  assert.equal(git("status","--porcelain"),before);assert.equal(git("show",":value.txt"),"staged");
  assert.equal(readFileSync(join(source,"value.txt"),"utf8"),"unstaged");assert.equal(git("branch","--show-current"),"main");
  assert.ok(r.merge.clean);assert.equal(readRelay(j).turns.at(-1).assessment.acceptance.code,0);
  git("commit","-qm","source progress");
  assert.deepEqual(mergeCheck(j,r.head).conflicts,["value.txt"]);
  const result=await run(j,()=>assert.fail("should only check the merge"));
  assert.equal(result.status,"conflict",result.summary);
});
test("weakened tests, replaced test runner and a green no-op cannot certify a task", async t => {
  const {add,git,source}=fixture(t);
  const j=add({reviewRounds:1});
  assert.ok(inspectDiff({...j, workspace:source},j.base).issues.length);
  const r=await run(j,req=>{
    write(req.cwd,"value.txt","ok");
    write(req.cwd,"behavior.test.cjs","// removed assertion\n");
    write(req.cwd,"package.json",JSON.stringify({scripts:{test:"exit 0"}}));
  });
  assert.equal(r.status,"needs_review",r.summary);
  assert.match(r.summary,/behavior\.test\.cjs/);assert.match(r.summary,/validation scripts/);
  assert.equal(git("rev-parse","HEAD"),j.base);
});
test("automatic review requires an affirmative verdict on the exact requirements, including redirects", async t => {
  const { add }=fixture(t);
  const job=add({accept:undefined,reviewRounds:2});
  job.corrections.push("support Unicode");
  const seen=[];
  const r=await run(job,req=>{
    if(req.mode==="agent"){write(req.cwd,"value.txt","ok");return;}
    seen.push(req.prompt);
    return JSON.stringify({approve:true,issues:[]});
  });
  assert.equal(r.status,"done",r.summary);assert.match(seen[0],/fix it[\s\S]+support Unicode/);
  assert.equal(readRelay(job).reviews[0].head,r.head);
});
test("pinned acceptance, deadline, budget reservations, and separate login launchers", async t=>{
  const {add}=fixture(t);
  const j=add();j.deadline=0;
  assert.equal((await run(j,()=>assert.fail())).status,"limit");
  const k=add();writeFileSync(k.accept,"");
  assert.match((await run(k,()=>assert.fail())).summary,/Acceptance script changed/);
  const fake={config:{targets:{paid:{}}},caps:()=>({cost:{billing:"metered",inputPerM:1,outputPerM:1},contextWindow:1e6,maxOutput:100}),costEstimate:()=>1.01};
  assert.equal(reserveBudget(fake,k,()=>{},"paid"),false);k.maxUsd=1.5;
  assert.ok(reserveBudget(fake,k,()=>{},"paid"));
  assert.equal(reserveBudget(fake,k,()=>{},"paid"),false);
  for(const platform of ["win32","darwin","linux"]) {
    const plan=loginItem({platform,command:"tasks",entry:"watchtower/cli.js",args:["run","--persistent"],systemd:true});
    assert.match(plan.file,/tasks/);assert.match(plan.content,/watchtower/);assert.match(plan.content,/--persistent/);
  }
});

test("hard-kill worker and supervisor mid-edit, recover the partial revision and finish exactly once", {timeout:180000},async t=>{
  const {dir,home,store,add,source}=fixture(t);
  const fake=join(dir,"agent.cjs"),config=join(dir,"agents.json");
  writeFileSync(fake,`const fs=require("node:fs");
    if(!fs.existsSync("partial.txt")){
      fs.writeFileSync("partial.txt","must survive");
      setTimeout(()=>process.exit(1),3500);
    } else {
      if(require("node:child_process").execFileSync("git",["show","HEAD:partial.txt"],{encoding:"utf8"})!=="must survive")process.exit(3);
      fs.writeFileSync("value.txt","ok");
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"done"}}));
    }`);
  writeFileSync(config,JSON.stringify({targets:{writer:{adapter:"codex",driver:"exec-json",bin:fake,provider:"test-baton"}}}));
  const j=add({config});
  const env={...process.env,CLIBATON_TASK_HOME:home,LOCALAPPDATA:dir,XDG_STATE_HOME:dir};
  delete env.NODE_TEST_CONTEXT;
  const scheduler=spawn(process.execPath,[cli,"tasks","run"],{env,cwd:source,windowsHide:true,stdio:"ignore"});
  const pid=await until(()=>existsSync(join(j.workspace,"partial.txt"))&&store.get(j.id).pid);
  assert.notEqual(scheduler.pid,pid);assert.equal(store.owner(),scheduler.pid);
  assert.ok(readRelay(j).editing);
  process.kill(pid,"SIGKILL");
  scheduler.kill("SIGKILL");
  const done=await until(()=>{const r=store.get(j.id);return !["running","queued"].includes(r.status)&&r;});
  assert.equal(done.status,"done",JSON.stringify(describe(store,done).history));
  assert.equal(done.crashes,1);assert.equal(readRelay(j).partials.length,1);
  assert.equal(gitAt(j.workspace,"rev-list","--count",j.base+"..HEAD"),"2");
  assert.equal(gitAt(source,"status","--porcelain"),"");
  assert.equal(digest(readFileSync(j.accept)),j.acceptHash);
});
