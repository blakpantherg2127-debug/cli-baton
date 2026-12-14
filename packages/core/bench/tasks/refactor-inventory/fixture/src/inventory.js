// Legacy order-total code. The refactor task in TASK.md cleans it up step by step.

export function calc(items, taxRate) {
  var subtotal = 0;
  for (var i = 0; i < items.length; i++) {
    subtotal = subtotal + items[i].price * items[i].qty;
  }
  var tax = subtotal * taxRate;
  return { subtotal: subtotal, tax: tax, total: subtotal + tax };
}

export function orderTotal(order) {
  return calc(order.items, order.taxRate).total;
}
