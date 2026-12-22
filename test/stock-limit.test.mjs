// Daily quantity limits: the website must never sell more of a capped item
// than the cafe made for the day, and must leave every other item exactly
// as it was.
//
//   node test/stock-limit.test.mjs

import { todaysCaps, soldByItem, stockLeftMap, orderCounts, todaysOrdersPath } from '../api/_stock.js';
import { hiloDateKey, hiloMidnightMs } from '../api/_specials.js';
import { checkStock } from '../api/order.js';

const STRAW = 'XXGJPGAS41NCG';
const VAN = 'RVSSKNP612YMJ';
const SAND = 'SANDWICH0001';
const PLATE = 'LOCOMOCO0001';

// 9 AM in Hilo on Dec 22 is 19:00 UTC.
const now = new Date('2026-12-22T19:00:00Z');
const nowMs = now.getTime();
const dailyLimits = {
  '2026-12-21': { [STRAW]: 5, [SAND]: 1 },   // yesterday: must be ignored
  '2026-12-22': { [STRAW]: 40, [VAN]: 20, [PLATE]: 3 },
  '2026-12-23': { [VAN]: 1 }                // tomorrow: must not apply yet
};
const catalog = new Map([
  [STRAW, { id: STRAW, name: 'Strawberry Tres Leches' }],
  [VAN, { id: VAN, name: 'Vanilla Tres Leches' }],
  [SAND, { id: SAND, name: 'Deli Sandwhich' }],
  [PLATE, { id: PLATE, name: 'Tuesday Special - Loco Moco Plate' }]
]);

// n line items of one item, the way Clover returns an order.
const lines = (id, n, extra = {}) => Array.from({ length: n }, () => ({ item: { id }, ...extra }));
const order = (lineItems, extra = {}) => ({
  state: 'locked', paymentState: 'PAID', createdTime: nowMs - 60 * 60 * 1000,
  lineItems: { elements: lineItems }, ...extra
});

let failed = 0;
function check(label, got, want) {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label.padEnd(48)} ${got ?? 'allowed'}`);
  if (!ok) console.log(`        wanted: ${want ?? 'allowed'}`);
}

console.log('Hilo dates');
check('today in Hilo is Dec 22', hiloDateKey(now), '2026-12-22');
check('11 PM Hilo is still Dec 22 (09:00 UTC next day)', hiloDateKey(new Date('2026-12-23T09:00:00Z')), '2026-12-22');
check('midnight Hilo is 10:00 UTC', new Date(hiloMidnightMs(now)).toISOString(), '2026-12-22T10:00:00.000Z');
check('orders query', todaysOrdersPath('M1', hiloMidnightMs(now)),
  `/v3/merchants/M1/orders?filter=createdTime%3E%3D${Date.parse('2026-12-22T10:00:00Z')}&expand=lineItems&limit=1000&offset=0`);

console.log('\nwhich caps apply');
const caps = todaysCaps(dailyLimits, now);
check('strawberry capped at 40 today', caps.get(STRAW), 40);
check('vanilla capped at 20 today', caps.get(VAN), 20);
check('yesterday\'s sandwich cap is ignored', caps.has(SAND), false);
check('tomorrow\'s vanilla 1 does not apply today', caps.get(VAN), 20);
check('a day with no entry has no caps', todaysCaps(dailyLimits, new Date('2026-12-29T19:00:00Z')).size, 0);
check('no dailyLimits at all has no caps', todaysCaps(undefined, now).size, 0);

console.log('\ncounting today\'s sales');
const orders = [
  order(lines(STRAW, 30)),                                     // register, paid
  order([...lines(STRAW, 8), ...lines(SAND, 2)]),              // mixed ticket
  order(lines(STRAW, 5), { state: 'voided' }),                 // voided
  order(lines(STRAW, 4), { deleted: true }),                   // deleted
  order(lines(STRAW, 3), { paymentState: 'REFUNDED' }),        // refunded in full
  order(lines(STRAW, 2, { refunded: true })),                  // refunded lines
  // our web order, card failed and the void did not go through
  order(lines(STRAW, 6), { paymentState: 'OPEN', note: 'PICKUP TODAY 11:00 AM | Test 8085551234' }),
  order(lines(VAN, 1), { paymentState: 'OPEN', note: 'PRE-ORDER \u00b7 PICKUP Wednesday Dec 23 at 10:30 AM' }),
  order(lines(VAN, 2), { paymentState: 'OPEN', createdTime: nowMs - 60 * 1000, note: 'PICKUP TODAY 11:00 AM | A 1' })
];
const sold = soldByItem(orders, caps.keys(), { now: nowMs, payEnabled: true });
check('strawberry: 30 + 8 counted, the rest skipped', sold.get(STRAW), 38);
check('vanilla: an unpaid web order a minute old counts', sold.get(VAN), 2);
check('voided order does not count', orderCounts(orders[2]), false);
check('deleted order does not count', orderCounts(orders[3]), false);
check('open register order counts (pay at counter)', orderCounts(order([], { paymentState: 'OPEN' })), true);
const soldPayOff = soldByItem(orders, caps.keys(), { now: nowMs, payEnabled: false });
check('card payment off: unpaid web orders are real', soldPayOff.get(STRAW), 44);

console.log('\nwhat the order check allows');
const left = stockLeftMap(caps, sold);
const ask = (id, qty) => checkStock(new Map([[id, qty]]), catalog, left);
check('strawberry: 40 cap, 38 sold, 2 left', left.get(STRAW), 2);
check('order 2 of the last 2', ask(STRAW, 2), null);
check('order 3 of the last 2', ask(STRAW, 3), 'Only 2 Strawberry Tres Leches left. Please lower the quantity.');
check('no cap today: 20 sandwiches', ask(SAND, 20), null);
check('cap 3, none sold, plate uses the dish name', ask(PLATE, 4), 'Only 3 Loco Moco Plate left. Please lower the quantity.');
const soldOut = stockLeftMap(new Map([[STRAW, 40]]), new Map([[STRAW, 43]]));
check('oversold at the counter reads as 0, not -3', soldOut.get(STRAW), 0);
check('0 left is sold out', checkStock(new Map([[STRAW, 1]]), catalog, soldOut),
  'Strawberry Tres Leches just sold out. Please take it out of your order.');
check('cart total across lines, beside an unlimited item',
  checkStock(new Map([[SAND, 2], [STRAW, 3]]), catalog, left),
  'Only 2 Strawberry Tres Leches left. Please lower the quantity.');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
