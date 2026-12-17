const SHIPPING_FEE = 5;

export function summarizeOrder(lines, freeShippingFrom) {
  let subtotal = 0;
  let itemCount = 0;
  for (const line of lines) {
    subtotal += line.price * line.qty;
    itemCount += line.qty;
  }
  const shipping = subtotal >= freeShippingFrom ? 0 : SHIPPING_FEE;
  return { subtotal, itemCount, shipping, total: subtotal + shipping };
}
