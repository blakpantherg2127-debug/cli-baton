// Invoice helpers. Money is always in integer cents.
export function openInvoices(invoices) {
  return invoices.filter((i) => i.status === "open");
}

export function totalCents(invoices) {
  return invoices.reduce((sum, i) => sum + i.cents, 0);
}
