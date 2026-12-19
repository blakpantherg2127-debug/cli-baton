// Live, opt-in. These are feature requests against unmodified upstream commits.
// Each task starts from the same pinned revision, never another agent's solution.
import { join, resolve } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { TaskStore, gitAt } from "../src/tasks.js";

const versions = {
  denque: "539105bb57854e997dd469221cdc52a0ad80e0a2",
  mnemonist: "1ed372c5e110198f09448e40f913cd8175fb1227",
  "lunr.js": "aa5a878f62a6bba1e8e5b95714899e17e8150b38"
};
const tasks = [];
const denque = (method, goal, check) => tasks.push(["denque", method, goal, `
const D = req("./index.js");
const q = new D();
for(let i=0;i<30;i++) q.push(i);
for(let i=0;i<22;i++) q.shift();
for(let i=30;i<49;i++) q.push(i);
const a = Array.from({length:27},(_,i)=>22+i);
assert.match(fs.readFileSync("index.d.ts","utf8"), /\\b${method}\\b/);
${check}`]);
const mn = (file, method, goal, check) => tasks.push(["mnemonist", file, `In ${file}.js implement ${goal}`, `
const C = req("./${file}.js");
assert.match(fs.readFileSync("${file}.d.ts","utf8"), /\\b${method}\\b/);
${check}`]);
const lunr = (label, goal, check) => tasks.push(["lunr.js", label, `Update lib sources and the tracked lunr.js bundle consistently. ${goal}`, `const L=req("./lunr.js");\n${check}`]);

denque("rotate", "Add rotate(n) in-place on Denque. Positive rotates right, negative left. Normalize huge integers, reject fractions with RangeError, return this and preserve capacity. Work directly on the ring in O(min(k, size-k)) moves.", `
assert.equal(q.rotate(1001),q);
assert.deepEqual(q.toArray(),a.slice(-2).concat(a.slice(0,-2)));
q.rotate(-1001); assert.deepEqual(q.toArray(),a); assert.throws(()=>q.rotate(.1),RangeError);
const b=new D([1,2,3],{capacity:3});b.rotate(-1).push(4);assert.deepEqual(b.toArray(),[3,1,4]);assert.equal(new D().rotate(8).size(),0);`);
denque("drain", "Add drain(count?, fromBack=false) to Denque. Remove up to count in removal order (default all), reject negative or non-integer counts with RangeError without partial mutation. Handle wrapped buffers and keep the queue reusable.", `
assert.deepEqual(q.drain(3,true),a.splice(-3).reverse()); assert.throws(()=>q.drain(-1),RangeError);
assert.throws(()=>q.drain(2.5),RangeError); assert.deepEqual(q.drain(0),[]);
assert.deepEqual(q.drain(9),a.splice(0,9));assert.deepEqual(q.drain(99),a);assert.deepEqual(q.drain(),[]);q.push(2);assert.deepEqual(q.drain(),[2]);`);
denque("slice", "Implement Denque.slice(start?, end?) with full Array.slice normalization, including negative offsets and infinities. Copy only the requested range from the ring, without materializing a full array. Do not mutate the queue.", `
q.toArray=()=>assert.fail("full copy");
for (const x of [-Infinity,-30,-3,0,2,4.5,Infinity,undefined,NaN]) for(const y of [-5,0,9,100,undefined])assert.deepEqual(q.slice(x,y),a.slice(x,y));
assert.equal(q.pop(),48);assert.equal(q.shift(),22);`);
denque("retain", "Implement in-place stable Denque.retain(predicate, thisArg?) returning the number removed. Pass value, original logical index and queue. Keep the queue unchanged if predicate throws. Support wrapped and bounded queues.", `
const ctx={};assert.throws(()=>q.retain((v,i)=>{if(i===4)throw Error("bad");return false}));assert.deepEqual(q.toArray(),a);
assert.equal(q.retain(function(v,i,d){assert.equal(this,ctx);assert.equal(d,q);assert.equal(v,a[i]);return i%3===0},ctx),18);
assert.deepEqual(q.toArray(),a.filter((v,i)=>i%3===0));q.retain(()=>false);q.unshift(1);assert.deepEqual(q.toArray(),[1]);`);
denque("indexOf", "Implement indexOf(value,fromIndex?) and lastIndexOf(value,fromIndex?) with Array semantics, strict equality and correct argument omission on Denque. O(1) extra space, no toArray. Cover wrapped and duplicate values.", `
q.push(22);a.push(22);q.push(NaN);a.push(NaN);q.toArray=()=>assert.fail("copy");
for(const m of ["indexOf","lastIndexOf"])for(const v of [22,NaN,48,99])for(const args of [[],[undefined],[0],[-3],[Infinity],[-Infinity],[-60],[3.5]])assert.equal(q[m](v,...args),a[m](v,...args));
assert.match(fs.readFileSync("index.d.ts","utf8"),/lastIndexOf/);`);
denque("reverse", "Add in-place Denque.reverse() and clone(). Reverse must return this, use O(1) extra space, and handle a wrapped ring. Clone returns an independent shallow copy retaining any capacity limit.", `
const copy=q.clone();assert.equal(q.reverse(),q);assert.deepEqual(q.toArray(),[...a].reverse());assert.deepEqual(copy.toArray(),a);
q.reverse().push(0);assert.equal(copy.peekBack(),48);const b=new D([1,2],{capacity:2}).clone();b.reverse().push(9);assert.deepEqual(b.toArray(),[1,9]);assert.equal(new D().reverse().length,0);`);

mn("queue","removeIf","Queue.removeIf(predicate,scope?) returning the removed count. Preserve FIFO order with a consumed prefix and pass (value,logical index,queue). Do not mutate on callback error.",`
const q=C.from(Array.from({length:150},(_,i)=>i));for(let i=0;i<43;i++)q.dequeue();const before=q.toArray(), ctx={};
assert.throws(()=>q.removeIf((v,i)=>{if(i===5)throw Error();return true}));assert.deepEqual(q.toArray(),before);
assert.equal(q.removeIf(function(v,i,z){assert.equal(v,43+i);assert.equal(z,q);assert.equal(this,ctx);return v%2},ctx),54);
q.enqueue(9);assert.deepEqual([...q],[...before.filter(x=>!(x%2)),9]);`);
mn("linked-list","reverse","LinkedList.reverse() in place without new nodes and LinkedList.pop() removing the last item. Keep both ends and size correct after mixed operations, reverse returns this.",`
const q=new C();assert.equal(q.pop(),undefined);q.push(1);q.push(2);q.unshift(3);const h=q.head;
assert.equal(q.reverse(),q);assert.deepEqual([...q],[2,1,3]);assert.equal(q.tail,h);
assert.equal(q.pop(),3);assert.equal(q.pop(),1);assert.equal(q.pop(),2);assert.equal(q.size,0);q.push(4);q.reverse();assert.equal(q.shift(),4);`);
mn("multi-set","intersection","non-mutating MultiSet.intersection(other) and difference(other) using min and clamped subtraction of multiplicities. Preserve object identity, counts, size and dimension.",`
const k={},a=new C(),b=new C();a.add(k,3);a.add("x",2);b.add(k,1);b.add("z",3);b.add("x",5);
const i=a.intersection(b),d=a.difference(b);assert.equal(i.size,3);assert.equal(i.dimension,2);assert.equal(i.count(k),1);assert.equal(d.size,2);assert.equal(d.count(k),2);assert.equal(a.size,5);assert.equal(b.size,9);assert.equal(a.difference(a).size,0);`);
mn("bi-map","swap","BiMap.swap(a,b) for two existing keys, also on the inverse. Exchange values atomically, update both views, return false for missing keys without mutation and true on success even for the same key.",`
const m=new C(),k={};m.set("a",1);m.set(k,2);assert.equal(m.swap(k,"x"),false);assert.equal(m.get(k),2);
assert.equal(m.swap(k,"a"),true);assert.equal(m.get(k),1);assert.equal(m.inverse.get(2),"a");assert.equal(m.inverse.swap(1,2),true);assert.equal(m.get(k),2);assert.equal(m.size,2);assert.equal(m.swap(k,k),true);`);
mn("trie-map","longestPrefix","TrieMap.longestPrefix(query) returning [prefix,value] for the longest stored key prefix of the query, or undefined. Walk once, support string keys, array mode, empty key and falsy values.",`
const t=new C();assert.equal(t.longestPrefix("a"),undefined);t.set("",0);t.set("a",1);t.set("abc",false);
assert.deepEqual(t.longestPrefix("abcd"),["abc",false]);assert.deepEqual(t.longestPrefix("ab"),["a",1]);assert.deepEqual(t.longestPrefix("x"),["",0]);t.delete("abc");assert.deepEqual(t.longestPrefix("abc"),["a",1]);
const u=new C(Array);u.set(["a","b"],4);assert.deepEqual(u.longestPrefix(["a","b","c"]),[["a","b"],4]);`);
mn("bit-set","flipRange","BitSet.flipRange(start,end) in place over a half-open interval, return this. Use word-level masks. Reject non-integer, reversed and out-of-bounds ranges with RangeError. Keep size and rank accurate.",`
const s=new C(101),a=Array(101).fill(0);for(const [l,r] of [[0,101],[31,65],[2,32],[32,32],[97,101],[0,64]]){assert.equal(s.flipRange(l,r),s);for(let i=l;i<r;i++)a[i]^=1;assert.deepEqual([...s],a);assert.equal(s.size,a.reduce((x,y)=>x+y,0));assert.equal(s.rank(49),a.slice(0,49).reduce((x,y)=>x+y,0))}
for(const p of [[-1,3],[1,102],[3,1],[1.5,3]])assert.throws(()=>s.flipRange(...p),RangeError);`);
mn("multi-map","replaceValues","MultiMap.replaceValues(key, iterable) returning the previous container or undefined. Respect Array and Set containers, remove keys on empty, update size and dimension, and leave the map unchanged if iteration throws.",`
for(const T of [Array,Set]){const m=new C(T);m.set("k",0);m.set("a",1);assert.deepEqual([...m.replaceValues("k",[1,2,1])],[0]);assert.equal(m.size,T===Array?4:3);assert.equal(m.dimension,2);
assert.throws(()=>m.replaceValues("k",(function*(){yield 1;throw Error()})()));assert.equal(m.size,T===Array?4:3);assert.equal(m.replaceValues("x",[]),undefined);m.replaceValues("k",[]);assert.equal(m.dimension,1);assert.equal(m.size,1);}`);
mn("circular-buffer","resize","CircularBuffer.resize(capacity) in place, preserving logical order and typed storage. Shrinking keeps the newest tail entries. Reject non-positive or fractional sizes with RangeError and return this.",`
const q=new C(Uint8Array,4);for(let i=0;i<7;i++)q.push(i);assert.equal(q.resize(3),q);assert.deepEqual([...q],[4,5,6]);q.resize(7);q.push(257);q.unshift(2);assert.deepEqual([...q],[2,4,5,6,1]);assert.equal(q.capacity,7);assert.equal(q.shift(),2);assert.equal(q.pop(),1);for(const n of [0,-1,1.5])assert.throws(()=>q.resize(n),RangeError);`);
mn("static-disjoint-set","componentSize","StaticDisjointSet.componentSize(i) and members(i) returning a plain sorted array. Track component size in near constant time through union and path compression. Handle redundant unions and singleton sets.",`
const d=new C(12);assert.equal(d.componentSize(0),1);d.union(2,7);d.union(3,4);d.union(7,4);d.union(2,3);d.union(3,3);for(const x of [2,3,4,7]){assert.equal(d.componentSize(x),4);assert.deepEqual(d.members(x),[2,3,4,7])}assert.deepEqual(d.members(0),[0]);`);

lunr("set","Fix lunr.Set cardinality for duplicates, and implement finite-set difference(other) non-mutating, with empty and complete operands supported and safe handling of prototype keys.",`
const a=new L.Set(["a","a","toString","__proto__"]),b=new L.Set(["a","z"]);assert.equal(a.length,3);const d=a.difference(b);assert.equal(d.length,2);assert.ok(d.contains("__proto__"));assert.ok(d.contains("toString"));assert.ok(!d.contains("a"));assert.ok(a.contains("a"));assert.ok(!a.difference(L.Set.complete).contains("a"));assert.ok(a.difference(L.Set.empty).contains("a"));`);
lunr("vector","Add Vector.add(other,scale=1) returning a new sparse vector, linear merge by index, combining duplicate indices and dropping zero sums. Preserve both inputs and correct magnitude caching.",`
const a=new L.Vector([1,4,4,6]),b=new L.Vector([1,2,3,5]);const n=a.magnitude();const c=a.add(b,-2);assert.deepEqual(c.toJSON(),[3,-10,4,6]);assert.equal(c.magnitude(),Math.sqrt(136));assert.deepEqual(a.add(b).toJSON(),[1,6,3,5,4,6]);assert.equal(a.magnitude(),n);assert.deepEqual(b.toJSON(),[1,2,3,5]);assert.deepEqual(a.add(a,-1).toJSON(),[]);`);
lunr("pipeline","Implement Pipeline.clone() with independent stack and Pipeline.replace(oldFn,newFn) replacing all identical references, throwing if absent. Return the pipeline from replace. Preserve serialization with registered functions.",`
const p=new L.Pipeline(),a=t=>t,b=t=>t;L.Pipeline.registerFunction(a,"aa");L.Pipeline.registerFunction(b,"bb");p.add(a,a);const q=p.clone();assert.equal(q.replace(a,b),q);assert.deepEqual(q.toJSON(),["bb","bb"]);assert.deepEqual(p.toJSON(),["aa","aa"]);assert.throws(()=>q.replace(a,b));q.reset();assert.deepEqual(p.toJSON(),["aa","aa"]);`);
lunr("tokens","Implement TokenSet.has(str) and TokenSet.prefix(prefix,limit?) returning lexicographically sorted matching strings from finite sets including exact matches. Traverse from the prefix without a full toArray scan. Allow zero, reject negative or fractional limits with RangeError.",`
const s=L.TokenSet.fromArray(["a","ab","abc","ax","b","bee"]);s.toArray=()=>assert.fail("full scan");assert.equal(s.has("be"),false);assert.equal(s.has("abc"),true);assert.deepEqual(s.prefix("a",3),["a","ab","abc"]);assert.deepEqual(s.prefix("be"),["bee"]);assert.deepEqual(s.prefix("",2),["a","ab"]);assert.deepEqual(s.prefix("c"),[]);assert.deepEqual(s.prefix("a",0),[]);assert.throws(()=>s.prefix("a",-1),RangeError);`);
lunr("cosine","Add Vector.cosineSimilarity(other) computing symmetric cosine with zero magnitude handled as 0, plus normalized() returning an independent unit vector or an empty one for zero magnitude. Respect sparsity, keep legacy similarity intact.",`
const a=new L.Vector([3,3,7,4]),b=new L.Vector([3,-2]),z=new L.Vector([]);assert.equal(a.cosineSimilarity(b),-.6);assert.equal(b.cosineSimilarity(a),-.6);assert.equal(z.cosineSimilarity(a),0);assert.deepEqual(a.normalized().toJSON(),[3,.6,7,.8]);assert.deepEqual(z.normalized().toJSON(),[]);assert.deepEqual(a.toJSON(),[3,3,7,4]);`);

const root = resolve(process.argv[2]);
if (process.argv[3] !== "--enqueue" || !process.env.CLIBATON_TASK_HOME) throw new Error("Use a separate CLIBATON_TASK_HOME, a benchmark directory and --enqueue.");
const store = new TaskStore();
if (store.list().length) throw new Error("Use an empty queue.");
for (const [project, sha] of Object.entries(versions)) {
  if (gitAt(join(root, project), "rev-parse", "HEAD") !== sha) throw new Error(`Expected ${project} at ${sha}`);
}
for (const [project, label, task, check] of tasks) {
  const accept = join(root, `${project}-${label}.mjs`);
  if (existsSync(accept)) throw new Error(`Exists: ${accept}`);
  writeFileSync(accept, `import assert from "node:assert/strict";import fs from "node:fs";import {createRequire} from "node:module";const req=createRequire(process.cwd()+"/index.js");\n${check}\n`);
  const verify = `node "${join(root, "node_modules/mocha/bin/mocha.js")}" -R dot -C` + (project === "lunr.js" ? ' "test/*.js" -u tdd -r ./test/test_helper.js' : "");
  const goal = `${task} ${project === "lunr.js" ? "Use Mocha TDD." : "Update the TypeScript declarations. Use Mocha BDD."} Add focused tests in a new test/*.js file. Do not edit existing tests, package metadata or install dependencies. Keep changes focused.`;
  const j = store.add({ goal, accept, verify, config: join(root, "agents.json"), on: ["codex"], maxTurns: 3, maxHours: 12 }, join(root, project));
  console.log(j.id, project, label);
}
store.close();
