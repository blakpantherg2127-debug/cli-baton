// A tiny expense ledger. Entries look like { date: "2026-03-14", amount: 12.5, category: "food", description: "lunch" }.
export function balance(entries) {
  let total = 0;
  for (const e of entries) total += e.amount;
  return total;
}
