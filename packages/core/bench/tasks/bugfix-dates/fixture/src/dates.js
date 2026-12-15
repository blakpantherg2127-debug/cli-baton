// Date helpers for the billing service. Dates are "YYYY-MM-DD" strings.
export function daysBetween(a, b) {
  return (new Date(`${b}T00:00:00`) - new Date(`${a}T00:00:00`)) / 86400000;
}

export function addBusinessDays(start, n) {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
