export const limit = 36;

export function readCart(products, saved) {
  const cart = new Map();
  try {
    const quantities = JSON.parse(saved);
    for (const { slug } of products) {
      const value = quantities?.[slug];
      if (Number.isInteger(value) && value > 0 && value <= limit) cart.set(slug, value);
    }
  } catch {
    // Storage can be unavailable or contain an older version of the demo.
  }
  return cart;
}

export function summarize(stores, cart) {
  let total = 0;
  let count = 0;
  const groups = [];
  for (const store of stores) {
    const items = store.products.filter(({ slug }) => cart.has(slug));
    if (!items.length) continue;
    let subtotal = 0;
    for (const { slug, cents } of items) {
      const quantity = cart.get(slug);
      count += quantity;
      subtotal += quantity * cents;
    }
    groups.push({ store, items, subtotal });
    total += subtotal;
  }
  return { total, count, groups };
}
