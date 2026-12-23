import { csvField } from "./csv.js";
const usd = (c) => (c / 100).toFixed(2);
const csv = (rows) => rows.map((r) => r.map(csvField).join(",")).join("\n");
const live = (xs) => xs.filter((i) => i.status !== "void");
export const exportInvoices = (xs) => csv([["invoice_id", "client", "amount", "due_date"], ...live(xs).map((i) => [i.id, i.customer, usd(i.cents), i.due])]);
export function exportSummary(xs) {
  const by = new Map();
  for (const i of live(xs)) { const k = i.customer.trim().toLowerCase(); const e = by.get(k) ?? { name: i.customer.trim(), n: 0, c: 0 }; e.n++; e.c += i.cents; by.set(k, e); }
  return csv([["client", "invoices", "amount"], ...[...by.values()].sort((a, b) => b.c - a.c || a.name.localeCompare(b.name)).map((e) => [e.name, e.n, usd(e.c)])]);
}
