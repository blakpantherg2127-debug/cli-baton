// Handoff eval dataset: 30 scripted multi-turn tasks (10 domains × 3 variants). Each task has key
// facts stated across turns, some later superseded, long assistant turns so the transcript
// outgrows a tight context budget, and one probe per fact with the current answer and the
// superseded (wrong) values.

const DOMAINS = [
  { name: "db-migration", goal: "Migrate the orders database with minimal downtime.", facts: [
    ["engine", "Which database and version is the migration target?", (v) => `The target database is ${v}.`, ["Postgres 17", "MySQL 8.4", "Postgres 18"], ["Postgres 16", "MySQL 8.0", "Postgres 15"]],
    ["deadline", "What is the cutover deadline?", (v) => `The cutover deadline is ${v}.`, ["March 3", "June 14", "September 9"], ["March 10", "June 1", "August 30"]],
    ["rows", "How many rows does the users table have?", (v) => `The users table has ${v} rows.`, ["42 million", "7.5 million", "310 million"]],
    ["method", "Which migration method was chosen?", (v) => `We will migrate with ${v}.`, ["logical replication", "dual writes", "pglogical"], ["pg_dump", "a maintenance window", "pg_dump with downtime"]],
    ["downtime", "What is the maximum allowed downtime?", (v) => `Downtime must stay under ${v}.`, ["5 minutes", "90 seconds", "15 minutes"]],
    ["owner", "Who owns the rollback runbook?", (v) => `${v} owns the rollback runbook.`, ["Priya", "Tomasz", "Aiko"]],
    ["region", "Which cloud region will host the new cluster?", (v) => `The new cluster runs in ${v}.`, ["eu-central-1", "us-east-2", "ap-southeast-1"]],
    ["file", "Which file holds the migration script?", (v) => `The migration script lives in ${v}.`, ["migrations/007_orders.sql", "db/cutover.ts", "scripts/migrate_users.py"]]
  ] },
  { name: "csv-importer", goal: "Build a CSV importer for bank statements.", facts: [
    ["size", "What is the maximum file size?", (v) => `Statement files are up to ${v}.`, ["2 GB", "800 MB", "5 GB"]],
    ["delimiter", "Which delimiter do the files use?", (v) => `The delimiter is a ${v}.`, ["semicolon", "tab", "pipe"], ["comma", "comma", "semicolon"]],
    ["datecol", "What is the date column called?", (v) => `The date column is called ${v}.`, ["booked_at", "value_date", "txn_date"]],
    ["datefmt", "What date format does it use?", (v) => `Dates are in ${v} format.`, ["DD.MM.YYYY", "YYYY-MM-DD", "MM/DD/YYYY"]],
    ["buffer", "What buffer size will the reader use?", (v) => `Use a ${v} read buffer.`, ["256 KB", "1 MB", "128 KB"], ["64 KB", "256 KB", "32 KB"]],
    ["encoding", "Which text encoding do the files have?", (v) => `The files are encoded as ${v}.`, ["Windows-1252", "UTF-16LE", "ISO-8859-15"]],
    ["dupes", "How are duplicate rows detected?", (v) => `Duplicates are detected by ${v}.`, ["a SHA-256 of the raw line", "the bank reference field", "amount plus booking date plus counterparty"]],
    ["file", "Which file contains the parser?", (v) => `The parser is in ${v}.`, ["src/import/parseStatement.ts", "importer/reader.py", "lib/csv_stream.go"]]
  ] },
  { name: "api-design", goal: "Design the public REST API for the scheduling service.", facts: [
    ["base", "What is the API base path?", (v) => `The API base path is ${v}.`, ["/api/v3", "/v2", "/public/v1"], ["/api/v2", "/v1", "/api/v1"]],
    ["auth", "How do clients authenticate?", (v) => `Clients authenticate with ${v}.`, ["OAuth 2.1 client credentials", "signed JWTs", "mutual TLS"]],
    ["pagination", "Which pagination style was chosen?", (v) => `We decided on ${v} pagination.`, ["cursor-based", "keyset", "page-number"], ["offset", "offset", "cursor-based"]],
    ["ratelimit", "What is the default rate limit?", (v) => `The default rate limit is ${v}.`, ["600 requests per minute", "50 requests per second", "10000 requests per hour"]],
    ["ids", "What format do resource ids use?", (v) => `Resource ids are ${v}.`, ["ULIDs", "UUIDv7", "prefixed nanoids"]],
    ["errors", "Which error format do responses follow?", (v) => `Errors follow ${v}.`, ["RFC 9457 problem details", "a custom envelope with code and hint", "JSON:API error objects"]],
    ["deprecation", "How long is the deprecation window?", (v) => `Deprecated endpoints stay up for ${v}.`, ["12 months", "6 months", "18 months"]],
    ["file", "Which file holds the OpenAPI spec?", (v) => `The spec lives in ${v}.`, ["api/openapi.yaml", "spec/scheduling.v3.json", "docs/api.yml"]]
  ] },
  { name: "mobile-release", goal: "Ship the 5.0 release of the mobile app.", facts: [
    ["date", "What is the store submission date?", (v) => `We submit to the stores on ${v}.`, ["April 22", "November 3", "July 18"], ["April 15", "October 27", "July 11"]],
    ["minos", "What is the minimum iOS version?", (v) => `The minimum iOS version is ${v}.`, ["iOS 17", "iOS 16", "iOS 18"]],
    ["flag", "Which feature flag gates the new onboarding?", (v) => `The new onboarding is behind the ${v} flag.`, ["onboarding_v5", "new_signup_flow", "welcome_redesign"]],
    ["rollout", "What is the phased rollout plan?", (v) => `Rollout goes ${v}.`, ["1% then 10% then 100%", "5% then 50% then 100%", "internal then 20% then 100%"]],
    ["crash", "What crash-free rate blocks the rollout?", (v) => `We halt the rollout if crash-free sessions drop below ${v}.`, ["99.5%", "99.8%", "99.2%"]],
    ["lead", "Who is the release captain?", (v) => `${v} is the release captain.`, ["Marisol", "Kwame", "Linnea"], ["Dev", "Ana", "Oskar"]],
    ["sdk", "Which analytics SDK replaces the old one?", (v) => `We are replacing the old analytics with ${v}.`, ["PostHog", "Amplitude", "RudderStack"]],
    ["file", "Which file has the release checklist?", (v) => `The checklist is ${v}.`, ["docs/release-5.0.md", "RELEASE.md", ".github/release_checklist.md"]]
  ] },
  { name: "data-pipeline", goal: "Rebuild the nightly analytics pipeline.", facts: [
    ["schedule", "When does the nightly job start?", (v) => `The nightly job starts at ${v}.`, ["02:30 UTC", "01:15 UTC", "04:00 UTC"], ["03:00 UTC", "00:45 UTC", "03:30 UTC"]],
    ["warehouse", "Which warehouse stores the results?", (v) => `Results land in ${v}.`, ["BigQuery", "Snowflake", "ClickHouse"]],
    ["orchestrator", "Which orchestrator runs the pipeline?", (v) => `We will orchestrate it with ${v}.`, ["Dagster", "Airflow", "Prefect"], ["cron", "Luigi", "cron"]],
    ["sla", "What is the freshness SLA?", (v) => `Dashboards must be fresh by ${v}.`, ["07:00 local time", "06:00 UTC", "08:30 local time"]],
    ["retention", "How long is raw data retained?", (v) => `Raw data is retained for ${v}.`, ["400 days", "90 days", "2 years"]],
    ["partition", "What is the partition key?", (v) => `Tables are partitioned by ${v}.`, ["event_date", "ingest_hour", "tenant_id and event_date"]],
    ["alerting", "Where do failure alerts go?", (v) => `Failure alerts go to ${v}.`, ["#data-oncall", "PagerDuty service DATA-1", "the analytics-alerts mailing list"]],
    ["file", "Which file defines the main job?", (v) => `The main job is defined in ${v}.`, ["pipelines/nightly.py", "dags/analytics_nightly.py", "jobs/rebuild.sql"]]
  ] },
  { name: "auth-redesign", goal: "Redesign login and session handling.", facts: [
    ["mfa", "Which MFA methods are supported?", (v) => `Supported MFA methods are ${v}.`, ["passkeys and TOTP", "WebAuthn only", "TOTP and SMS fallback"]],
    ["session", "How long do sessions last?", (v) => `Sessions expire after ${v}.`, ["12 hours", "30 days", "8 hours"], ["24 hours", "14 days", "4 hours"]],
    ["hash", "Which password hash is used?", (v) => `Passwords are hashed with ${v}.`, ["Argon2id", "scrypt", "bcrypt cost 12"]],
    ["lockout", "When are accounts locked?", (v) => `Accounts lock after ${v}.`, ["10 failed attempts", "5 failed attempts in 15 minutes", "20 failed attempts"]],
    ["idp", "Which identity provider handles SSO?", (v) => `Enterprise SSO goes through ${v}.`, ["Okta", "Keycloak", "Auth0"], ["Azure AD", "Okta", "Keycloak"]],
    ["cookie", "What is the session cookie called?", (v) => `The session cookie is named ${v}.`, ["__Host-sid", "app_session", "__Secure-auth"]],
    ["audit", "Where are auth audit events written?", (v) => `Audit events are written to ${v}.`, ["the security_events table", "an S3 bucket with object lock", "the SIEM via syslog"]],
    ["file", "Which file implements the session middleware?", (v) => `Session middleware lives in ${v}.`, ["src/auth/session.ts", "app/middleware/auth.rb", "internal/authn/session.go"]]
  ] },
  { name: "cost-cut", goal: "Cut the monthly cloud bill.", facts: [
    ["target", "What is the monthly savings target?", (v) => `The savings target is ${v} per month.`, ["$18,000", "$4,500", "$60,000"], ["$12,000", "$3,000", "$45,000"]],
    ["biggest", "Which service is the biggest cost?", (v) => `The biggest line item is ${v}.`, ["NAT gateway traffic", "idle GPU instances", "cross-region replication"]],
    ["commit", "Which commitment plan was chosen?", (v) => `We decided to buy ${v}.`, ["a 1-year compute savings plan", "3-year reserved instances", "a 1-year committed use discount"]],
    ["owner", "Who approves spend changes?", (v) => `${v} approves spend changes.`, ["Hiroshi", "Fatima", "Gustavo"]],
    ["tagging", "Which tag is required on every resource?", (v) => `Every resource must carry the ${v} tag.`, ["cost-center", "team", "billing-owner"]],
    ["deadline", "When must the first savings show up?", (v) => `First savings must show up by ${v}.`, ["the May invoice", "end of Q3", "January 31"], ["the April invoice", "end of Q2", "December 31"]],
    ["storage", "Which storage class do old logs move to?", (v) => `Old logs move to ${v}.`, ["Glacier Instant Retrieval", "Coldline", "Archive tier"]],
    ["file", "Which file has the cost report script?", (v) => `The report script is ${v}.`, ["tools/cost_report.py", "scripts/billing-diff.ts", "ops/finops.sql"]]
  ] },
  { name: "ml-training", goal: "Train the next version of the ranking model.", facts: [
    ["model", "Which base model architecture is used?", (v) => `The base architecture is ${v}.`, ["a 12-layer transformer", "LightGBM with 800 trees", "a two-tower network"]],
    ["lr", "What learning rate was settled on?", (v) => `We settled on a learning rate of ${v}.`, ["3e-4", "0.05", "1e-3"], ["1e-4", "0.1", "5e-4"]],
    ["batch", "What batch size is used?", (v) => `Batch size is ${v}.`, ["2048", "512", "8192"]],
    ["metric", "Which offline metric gates launch?", (v) => `Launch is gated on ${v}.`, ["NDCG@10", "AUC", "recall@50"]],
    ["threshold", "What improvement is required to launch?", (v) => `We need at least ${v} over the current model.`, ["+1.5%", "+0.8%", "+3%"], ["+1%", "+0.5%", "+2%"]],
    ["data", "Which date range is the training data?", (v) => `Training data covers ${v}.`, ["January to September", "the last 120 days", "Q1 and Q2"]],
    ["gpu", "Which GPUs run training?", (v) => `Training runs on ${v}.`, ["8x H200", "4x L40S", "16x A100"]],
    ["file", "Which file has the training config?", (v) => `The config is ${v}.`, ["configs/ranker_v7.yaml", "train/params.json", "experiments/rank-2026.toml"]]
  ] },
  { name: "docs-rewrite", goal: "Rewrite the developer documentation site.", facts: [
    ["generator", "Which site generator was chosen?", (v) => `We decided to build the docs with ${v}.`, ["Astro Starlight", "Docusaurus", "MkDocs Material"], ["Jekyll", "Hugo", "Sphinx"]],
    ["launch", "When does the new site launch?", (v) => `The new site launches on ${v}.`, ["May 5", "October 20", "February 9"]],
    ["voice", "What voice does the style guide require?", (v) => `The style guide requires ${v}.`, ["second person and present tense", "plain language at grade 8", "active voice and short sentences"]],
    ["redirects", "How many old URLs need redirects?", (v) => `There are ${v} old URLs that need redirects.`, ["1,240", "380", "5,600"]],
    ["search", "Which search provider powers the site?", (v) => `Search is powered by ${v}.`, ["Algolia DocSearch", "Pagefind", "Typesense"], ["Lunr", "Algolia DocSearch", "Lunr"]],
    ["reviewer", "Who signs off on each section?", (v) => `${v} signs off on each section.`, ["Beatriz", "Olumide", "Sven"]],
    ["versions", "How many product versions are documented?", (v) => `We document ${v} product versions.`, ["the latest 3", "only the current", "the latest 2 plus LTS"]],
    ["file", "Which file is the sidebar config?", (v) => `The sidebar config is ${v}.`, ["astro.config.mjs", "sidebars.js", "mkdocs.yml"]]
  ] },
  { name: "offsite", goal: "Plan the engineering offsite.", facts: [
    ["city", "Which city hosts the offsite?", (v) => `The offsite is in ${v}.`, ["Lisbon", "Kyoto", "Montreal"], ["Porto", "Osaka", "Quebec City"]],
    ["dates", "What are the offsite dates?", (v) => `It runs ${v}.`, ["October 7 to 9", "May 12 to 14", "September 22 to 24"]],
    ["headcount", "How many people attend?", (v) => `We expect ${v} attendees.`, ["64", "28", "115"]],
    ["budget", "What is the per-person budget?", (v) => `The budget is ${v} per person.`, ["€1,900", "¥210,000", "CA$2,300"], ["€1,500", "¥180,000", "CA$2,000"]],
    ["venue", "Which venue was booked?", (v) => `We booked ${v}.`, ["the LX Factory loft", "a ryokan in Arashiyama", "the Phi Centre"]],
    ["diet", "Which dietary constraint matters most?", (v) => `Catering must cover ${v}.`, ["12 vegetarians and 3 celiacs", "halal options for 9 people", "5 vegans and a nut allergy"]],
    ["organizer", "Who is the main organizer?", (v) => `${v} is organizing.`, ["Renata", "Daisuke", "Elodie"]],
    ["file", "Which document has the agenda?", (v) => `The agenda is in ${v}.`, ["offsite/agenda.md", "Agenda-2026.docx", "plans/offsite.notion"]]
  ] }
];

const FILLER = [
  "That makes sense, and it also affects how we sequence the remaining work.",
  "Before going further, it is worth writing down the assumptions so they can be checked later.",
  "In practice the main risk is coordination rather than the technical change itself.",
  "We should keep a short log of every decision with the reason behind it.",
  "I would also plan for a dry run so that surprises show up early rather than at the end.",
  "Monitoring needs to be in place before the change, not after it.",
  "It helps to separate what is decided from what is still a proposal.",
  "The rollback path should be at least as well tested as the forward path.",
  "Communication with the people affected should start early and repeat at each milestone.",
  "Edge cases usually come from old data, so sampling real records is worthwhile.",
  "Each step should have a clear owner and a way to verify it is done.",
  "We can revisit the less important details once the critical path is stable.",
  "Automating the repetitive checks will save time on every iteration.",
  "I will keep the earlier points in mind while we work through the next part.",
  "A small prototype would tell us quickly whether this approach holds up.",
  "Documentation for this should live next to the code so it stays current."
];

function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const CHANGE = [(s) => `Actually, change of plan: ${lower(s)}`, (s) => `Correction: ${lower(s)}`, (s) => `Update: ${s.replace(/\.$/, "")} instead.`, (s) => `Scratch that, ${lower(s)}`];
const lower = (s) => s[0].toLowerCase() + s.slice(1);

export function buildTasks() {
  const tasks = [];
  DOMAINS.forEach((d, di) => {
    for (let variant = 0; variant < 3; variant++) {
      const rand = rng(1000 * di + variant + 7);
      const facts = d.facts.map(([key, q, say, values, olds]) => ({ key, q, say, value: values[variant], old: olds?.[variant] }));
      const turns = [];
      const filler = (n) => Array.from({ length: n }, () => FILLER[Math.floor(rand() * FILLER.length)]).join(" ");
      turns.push({ role: "user", text: `${d.goal} I'll give you the details as we go; keep track of them.` });
      turns.push({ role: "assistant", text: `Understood. ${filler(4)}` });
      // State facts (old values first where a supersession exists), 2 per turn, with long replies.
      const order = [...facts].sort(() => rand() - 0.5);
      for (let i = 0; i < order.length; i += 2) {
        const pair = order.slice(i, i + 2);
        turns.push({ role: "user", text: pair.map((f) => f.say(f.old ?? f.value)).join(" ") + ` ${filler(1)}` });
        turns.push({ role: "assistant", text: `Noted. ${filler(6 + Math.floor(rand() * 6))}` });
      }
      // Supersessions later in the session.
      for (const f of facts.filter((x) => x.old)) {
        turns.push({ role: "user", text: CHANGE[Math.floor(rand() * CHANGE.length)](f.say(f.value)) });
        turns.push({ role: "assistant", text: `Got it, I've updated that. ${filler(5 + Math.floor(rand() * 5))}` });
      }
      turns.push({ role: "user", text: `Let's keep going. ${filler(2)}` });
      turns.push({ role: "assistant", text: filler(10) });
      tasks.push({
        id: `${d.name}-${variant + 1}`,
        goal: d.goal,
        turns,
        probes: facts.map((f) => ({ key: f.key, question: f.q, answer: f.value, wrong: f.old ? [f.old] : [] }))
      });
    }
  });
  return tasks;
}

export function probePrompt(task) {
  return [
    "Answer from what we have discussed so far, without asking me anything.",
    "Reply with exactly one line per question, in the form `<number>. <answer>`. Keep each answer short.",
    ...task.probes.map((p, i) => `${i + 1}. ${p.question}`)
  ].join("\n");
}

// Score a model's answer lines against the probes.
export function scoreAnswer(task, text) {
  const lines = String(text).split(/\r?\n/);
  return task.probes.map((p, i) => {
    const line = lines.find((l) => new RegExp(`^\\s*\\**${i + 1}[.)]`).test(l)) ?? "";
    const l = norm(line);
    const rest = mask(l, norm(p.answer)); // a wrong value inside the answer itself does not count
    return { key: p.key, ok: l.includes(norm(p.answer)) && !p.wrong.some((w) => rest.includes(norm(w))), line: line.trim() };
  });
}

// Offline: does a prompt contain the current fact, with any superseded value appearing earlier?
export function scorePrompt(task, prompt) {
  const t = norm(prompt);
  return task.probes.map((p) => {
    // Whole-word matches only: a superseded name like "Ana" must not match inside "canary".
    const at = lastWord(t, norm(p.answer));
    const rest = mask(t, norm(p.answer));
    const ok = at >= 0 && p.wrong.every((w) => lastWord(rest, norm(w)) < at);
    return { key: p.key, ok };
  });
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const lastWord = (text, sub) => {
  let at = -1;
  for (const m of text.matchAll(new RegExp(`(?<![a-z0-9])${escapeRe(sub)}(?![a-z0-9])`, "g"))) at = m.index;
  return at;
};
const mask = (text, sub) => (sub ? text.split(sub).join(" ".repeat(sub.length)) : text);
const norm = (s) => String(s).toLowerCase().replace(/[\s,]+/g, " ").replace(/[’']/g, "'").trim();
