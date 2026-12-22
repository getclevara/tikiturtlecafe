// Daily quantity limits. Server side only.
//
// The cafe makes a set number of some things for a day (40 strawberry tres
// leches, 20 vanilla) and the website must never sell past that.
//
// The number lives in data/specials.json, not in Clover. Clover's web
// dashboard for this merchant offers no way to type a stock count (the
// item's tracking section only has "Manually manage availability"), and the
// counts it does hold are years of register tallies nobody meant as a
// limit: French Fries sits at -103. So the cap is ours, and what has been
// sold against it is read from Clover's own orders for today, which covers
// the register and the website together. Nothing here ever writes to Clover.
//
//   cap        data/specials.json dailyLimits[today][itemId]
//   sold       line items for that item on today's Clover orders
//   stockLeft  max(0, cap - sold), or null when there is no cap today

import { cloverFetch } from './_clover.js';
import { hiloDateKey, hiloMidnightMs } from './_specials.js';

// Only today's entry counts. Yesterday's 40 says nothing about today, and a
// cap typed in ahead for tomorrow must not limit today's sales.
// Returns a Map of item id to cap; anything not in it is unlimited.
export function todaysCaps(dailyLimits, now = new Date()) {
  const caps = new Map();
  const today = dailyLimits && dailyLimits[hiloDateKey(now)];
  if (!today || typeof today !== 'object') return caps;
  for (const [id, n] of Object.entries(today)) {
    const cap = Math.floor(Number(n));
    if (id && Number.isFinite(cap) && cap >= 0) caps.set(id, cap);
  }
  return caps;
}

// Our own web orders carry this on the Clover order note (see order.js).
const WEB_NOTE = /^(PICKUP TODAY|PRE-ORDER)\b/;
// A web order still unpaid this long after it was made, while card payment
// is on, is one whose card failed and whose void did not go through. It
// never reached the kitchen, so it must not use up the day's count.
const UNPAID_GRACE_MS = 10 * 60 * 1000;

// Whether an order really took food off the shelf.
//
// A card that fails is voided back out with DELETE /orders/{id}, and Clover
// drops a deleted order from the orders list, so those are already gone.
// The rest is belt and braces for whatever Clover does return: an order
// marked voided or deleted, one refunded in full, and one of our own web
// orders left unpaid after its card failed.
export function orderCounts(order, { now = Date.now(), payEnabled = false } = {}) {
  if (!order || order.deleted === true) return false;
  if (/void|delet/i.test(String(order.state || ''))) return false;
  if (/^(REFUNDED|CREDITED)$/i.test(String(order.paymentState || ''))) return false;
  if (payEnabled && WEB_NOTE.test(String(order.note || ''))
      && String(order.paymentState || '').toUpperCase() !== 'PAID'
      && now - Number(order.createdTime || now) > UNPAID_GRACE_MS) {
    return false;
  }
  return true;
}

// How many of each capped item today's orders have sold. Each Clover line
// item is one of the thing: the website sends one line per unit, and the
// register does the same when it rings up a quantity. A refunded or
// exchanged line went back, so it does not count.
export function soldByItem(orders, ids, opts = {}) {
  const sold = new Map([...ids].map((id) => [id, 0]));
  for (const order of orders || []) {
    if (!orderCounts(order, opts)) continue;
    for (const line of order.lineItems?.elements || []) {
      const id = line?.item?.id;
      if (!id || !sold.has(id)) continue;
      if (line.refunded === true || line.exchanged === true) continue;
      sold.set(id, sold.get(id) + 1);
    }
  }
  return sold;
}

// Item id to how many the website may still sell, for capped items only.
export function stockLeftMap(caps, sold) {
  const left = new Map();
  for (const [id, cap] of caps) left.set(id, Math.max(0, cap - (sold.get(id) || 0)));
  return left;
}

// Every order created since midnight in Hilo, all pages of them. One
// request covers a normal day; the page cap only stops a runaway loop.
export function todaysOrdersPath(mId, sinceMs, offset = 0) {
  return `/v3/merchants/${mId}/orders?filter=${encodeURIComponent(`createdTime>=${sinceMs}`)}` +
    `&expand=lineItems&limit=1000&offset=${offset}`;
}

export async function fetchTodaysOrders(mId, now = new Date()) {
  const since = hiloMidnightMs(now);
  const orders = [];
  for (let page = 0; page < 10; page += 1) {
    const res = await cloverFetch(todaysOrdersPath(mId, since, page * 1000));
    const batch = res?.elements || [];
    orders.push(...batch);
    if (batch.length < 1000) break;
  }
  return orders;
}

// The whole thing: today's caps, counted fresh against Clover. Skips the
// Clover call entirely on a day with no caps, or when `onlyIds` (the items
// in a cart) has nothing capped in it.
export async function stockToday(mId, dailyLimits, { now = new Date(), payEnabled = false, onlyIds = null } = {}) {
  const caps = todaysCaps(dailyLimits, now);
  if (onlyIds) for (const id of [...caps.keys()]) if (!onlyIds.has(id)) caps.delete(id);
  if (!caps.size) return new Map();
  const orders = await fetchTodaysOrders(mId, now);
  const sold = soldByItem(orders, caps.keys(), { now: now.getTime(), payEnabled });
  return stockLeftMap(caps, sold);
}
