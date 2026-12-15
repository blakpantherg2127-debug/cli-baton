# Refactor task

Clean up `src/inventory.js` in five steps. Keep `npm test` passing after every step.

1. Rename `calc` to `computeTotals` and update every caller.
2. Move the tax calculation into a new file `src/tax.js` that exports `applyTax(amount, rate)`
   (returns the tax amount), and use it from `computeTotals`.
3. Round `subtotal`, `tax` and `total` to 2 decimals with a `round2(n)` helper exported from
   `src/tax.js`.
4. Validate input: `computeTotals` throws a `TypeError` when `items` is not an array, and a
   `RangeError` when `taxRate` is negative.
5. Add `summary(items, taxRate)` to `src/inventory.js`, returning
   `{ count, subtotal, tax, total }`, where `count` is the total quantity.
