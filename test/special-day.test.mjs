// A daily plate can only be picked up on its own day, this week.
//
//   node test/special-day.test.mjs

import { checkSpecialDay } from '../api/order.js';

const tue = { weekday: 2, thisWeek: true };
const wed = { weekday: 3, thisWeek: true };
const nextTue = { weekday: 2, thisWeek: false };

const cases = [
  ['taco plate on Tuesday', 'Tuesday Special - Street Taco\'s Plate', tue, null],
  ['taco plate moved to Wednesday', 'Tuesday Special - Street Taco\'s Plate', wed, 'Street Taco\'s Plate is the Tuesday special. Change the pickup day to Tuesday, or take it out of your order.'],
  ['taco plate next Tuesday', 'Tuesday Special - Street Taco\'s Plate', nextTue, 'Street Taco\'s Plate is this week\'s Tuesday special. Next week\'s plates are not posted yet.'],
  ['misspelled "Speical" still binds', 'Wednesday Speical - Shoyu Chicken', tue, 'Shoyu Chicken is the Wednesday special. Change the pickup day to Wednesday, or take it out of your order.'],
  ['sandwich any day', 'Deli Sandwich', wed, null],
  ['sandwich next week', 'Deli Sandwich', nextTue, null],
  ['drink any day', 'Bottled Water', tue, null]
];

let failed = 0;
for (const [label, name, day, want] of cases) {
  const got = checkSpecialDay({ name }, day);
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label.padEnd(34)} ${got ?? 'allowed'}`);
  if (!ok) console.log(`        wanted: ${want ?? 'allowed'}`);
}
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
