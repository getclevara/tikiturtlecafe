// Quantity limits: the website must never sell more of a limited item than
// the cafe made, and must leave every other item exactly as it was.
//
//   node test/stock-limit.test.mjs

import { stockLeft, isStockTracked } from '../api/_clover.js';
import { checkStock, stockToWrite } from '../api/order.js';

const cat = (...names) => ({ elements: names.map((name) => ({ name })) });

// Shaped from the real register (read from /api/menu?audit=1 on Dec 22).
const items = {
  // No stock record at all: most of the menu.
  sandwich: { id: 'SAND', name: 'Deli Sandwhich', categories: cat('Sandwiches/Wraps') },
  // The owner set 5 and switched on Clover's auto-manage.
  tres5: { id: 'TRES5', name: 'Strawberry Tres Leches', autoManage: true, itemStock: { quantity: 5 }, categories: cat('Dessert') },
  // Same idea, opted in with the "Limited" category instead.
  vanilla5: { id: 'VAN5', name: 'Vanilla Tres Leches', itemStock: { quantity: 5 }, categories: cat('Dessert', 'Limited') },
  // Sold down to nothing.
  tres0: { id: 'TRES0', name: 'Strawberry Tres Leches', autoManage: true, itemStock: { quantity: 0 }, categories: cat('Dessert') },
  // Years of register sales, never meant as a limit.
  fries: { id: 'FRIES', name: 'French Fries', itemStock: { quantity: -103 }, categories: cat('Daily Special') },
  // A small leftover positive count nobody is tracking.
  chef: { id: 'CHEF', name: 'Chefʻs Salad', itemStock: { quantity: 6 }, categories: cat('Salad') },
  // A tracked item the register oversold: still sold out, not unlimited.
  oversold: { id: 'OVER', name: 'Spam Musubi', autoManage: true, itemStock: { quantity: -2 }, categories: cat('Sides') },
  // Clover allows decimal counts. Half a cake is not one more cake.
  half: { id: 'HALF', name: 'Pumpkin Tres Leches', autoManage: true, itemStock: { quantity: 2.5 }, categories: cat('Dessert') },
  // A weekday plate is named for the dish, not the register row.
  plate: { id: 'PLATE', name: 'Monday Special - Loco Moco Plate', itemStock: { quantity: 3 }, categories: cat('Daily Special', 'Limited') }
};
const catalog = new Map(Object.values(items).map((i) => [i.id, i]));
const ask = (id, qty) => checkStock(new Map([[id, qty]]), catalog);

let failed = 0;
function check(label, got, want) {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label.padEnd(44)} ${got ?? 'allowed'}`);
  if (!ok) console.log(`        wanted: ${want ?? 'allowed'}`);
}

console.log('which items are limited');
check('no stock record is unlimited', stockLeft(items.sandwich), null);
check('auto-managed count of 5', stockLeft(items.tres5), 5);
check('"Limited" category count of 5', stockLeft(items.vanilla5), 5);
check('tracked and at 0', stockLeft(items.tres0), 0);
check('stale -103 on untracked fries', stockLeft(items.fries), null);
check('stale +6 on untracked salad', stockLeft(items.chef), null);
check('tracked and oversold to -2 reads as 0', stockLeft(items.oversold), 0);
check('decimal 2.5 rounds down to 2', stockLeft(items.half), 2);
check('isStockTracked false for missing item', isStockTracked(undefined), false);

console.log('\nwhat the order check allows');
check('unlimited item, 20 of them', ask('SAND', 20), null);
check('5 left, order 5', ask('TRES5', 5), null);
check('5 left, order 6', ask('TRES5', 6), 'Only 5 Strawberry Tres Leches left. Please lower the quantity.');
check('Limited category, order 6 of 5', ask('VAN5', 6), 'Only 5 Vanilla Tres Leches left. Please lower the quantity.');
check('0 left is sold out', ask('TRES0', 1), 'Strawberry Tres Leches just sold out. Please take it out of your order.');
check('oversold tracked item is sold out', ask('OVER', 1), 'Spam Musubi just sold out. Please take it out of your order.');
check('stale -103 fries do not block', ask('FRIES', 3), null);
check('stale +6 salad does not cap at 6', ask('CHEF', 8), null);
check('plate uses the dish name', ask('PLATE', 4), 'Only 3 Loco Moco Plate left. Please lower the quantity.');
check('cart total of 6 against 5, beside unlimited',
  checkStock(new Map([['SAND', 2], ['TRES5', 6]]), catalog),
  'Only 5 Strawberry Tres Leches left. Please lower the quantity.');

console.log('\ncounting down after a paid order');
check('Clover left it alone: write 40 - 3', stockToWrite(40, 40, 3), 37);
check('Clover already counted it', stockToWrite(40, 37, 3), null);
check('counter sold more meanwhile', stockToWrite(40, 35, 3), null);
check('unreadable count: leave it', stockToWrite(40, NaN, 3), null);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
