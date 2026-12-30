// What cli-baton's own messages look like, for Copy a report (D-347): every message `watch` and `dashboard`
// can print, as its fixed words with a gap where a file, project, branch, goal or anything else goes.
// The report keeps the fixed words of a line it recognizes and fills a gap only with what can't say who
// you are or what you work on (a time, a number, an agent's name, cli-baton's own words).
//
//   node windows/report-lines.mjs report-lines.txt          the list the app reads (the build writes it)
//   node windows/report-lines.mjs --made-up lines.txt        every message with made-up file names, project
//                                                             names, branches and goals in it, quoted and not,
//                                                             and lines.txt.secrets: what must not be left
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const ts = createRequire(join(root, "package.json"))("typescript");
const GAP = "\u001f";

function sources() {
  const out = [], walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith(".js")) out.push(p); } };
  walk(join(root, "packages", "core", "src"));
  return [...out, join(root, "packages", "core", "bin", "cli-baton.js")];
}

/** Each message line as its fixed words around gaps ([words, words, ...], one more than gaps), and fixed strings. */
export function messages() {
  const lines = new Map(), fixed = new Set();
  for (const file of sources()) {
    const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (node) => {
      if (ts.isTemplateExpression(node)) {
        // Split at line ends: the log has one line at a time.
        let cur = [node.head.text];
        const parts = [cur];
        const words = (text) => { const bits = text.split("\n"); cur[cur.length - 1] += bits[0]; for (const b of bits.slice(1)) { cur = [b]; parts.push(cur); } };
        cur[0] = ""; words(node.head.text);
        for (const span of node.templateSpans) { cur.push(""); words(span.literal.text); }
        for (const p of parts) {
          const all = p.join("");
          if (p.length > 1 && /[A-Za-z]{2,}/.test(all)) lines.set(p.join(GAP), p);
        }
      } else if ((ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) && /[A-Za-z]{2,}.* /.test(node.text) && !node.text.includes("\n")) {
        fixed.add(node.text.trim());
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return { lines: [...lines.values()], fixed: [...fixed] };
}

const MADE_UP = [
  "ledger-sync.ts", "billing/ledger-sync.ts", "Quarterly Forecast.xlsx", ".globexrc", "src\\billing\\ledger-sync.ts",
  "globex-storefront", "Globex Storefront", "fix-globex-invoices", "feature/globex-invoices",
  "migrate the Globex invoices to the new ledger", "Make the checkout show Globex delivery dates",
];
const SECRETS = ["ledger-sync", "Quarterly", "Forecast", "globexrc", "globex", "Globex"];

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith("report-lines.mjs")) {
  const { lines, fixed } = messages();
  if (process.argv[2] === "--made-up") {
    const out = process.argv[3], text = [], secrets = [];
    let turn = 0;
    const add = (line, secret) => { text.push(line); secrets.push(secret); };
    const who = ["watch: ", "watch! ", "dashboard: ", "dashboard! "];
    for (const p of lines) {
      for (const quote of ["", "\"", "`", "'", "\u201c"]) {
        const end = quote === "\u201c" ? "\u201d" : quote;
        const v = MADE_UP[turn++ % MADE_UP.length];
        const line = p.map((w, i) => (i ? quote + v + end : "") + w).join("");
        const secret = SECRETS.find((s) => v.includes(s));
        add(`2026-12-29T10:00:00 ${who[turn % 4]}${line}`, secret);
        // As watch prints them: after the time, or after what refused a relay.
        if (turn % 7 === 0) add(`2026-12-29T10:00:00 watch: 10:00:00 PM  ${line}`, secret);
        if (turn % 11 === 0) add(`2026-12-29T10:00:00 watch:   no relay: ${line}`, secret);
      }
    }
    writeFileSync(out, text.join("\r\n") + "\r\n", "utf8");
    writeFileSync(out + ".secrets", secrets.join("\r\n") + "\r\n", "utf8");
    console.log(`${text.length} lines from ${lines.length} messages`);
  } else {
    const out = process.argv[2] || "report-lines.txt";
    writeFileSync(out, [...lines.map((p) => "T\t" + p.join(GAP)), ...fixed.map((f) => "F\t" + f)].join("\n") + "\n", "utf8");
    console.log(`${lines.length} messages and ${fixed.length} fixed strings`);
  }
}
