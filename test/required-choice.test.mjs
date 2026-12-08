// A meat has to be picked online, whatever Clover's minimum says.
//
//   node test/required-choice.test.mjs

import { groupMinimum } from '../api/_clover.js';
import { checkRequired } from '../api/order.js';

let failed = 0;
function check(label, got, want) {
  const ok = got === want;
  if (!ok) failed += 1;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label.padEnd(44)} ${got ?? 'allowed'}`);
  if (!ok) console.log(`        wanted: ${want ?? 'allowed'}`);
}

// The rule itself.
check('Meat Choice at Clover min 0', groupMinimum({ name: 'Meat Choice', minRequired: 0 }), 1);
check('Taco Protein at Clover min 0', groupMinimum({ name: 'Taco Protein', minRequired: 0 }), 1);
check('Sandwich Meat keeps Clover min 1', groupMinimum({ name: 'Sandwich Meat', minRequired: 1 }), 1);
check('Salsa stays optional', groupMinimum({ name: 'Salsa', minRequired: 0 }), 0);
check('Bread keeps Clover min 1', groupMinimum({ name: 'Bread', minRequired: 1 }), 1);
check('"Meatless" is not a meat group', groupMinimum({ name: 'Meatless Options', minRequired: 0 }), 0);

// Applied to a taco plate, as it looked on Dec 8.
const plate = { name: 'Tuesday Special - Street Taco\'s Plate', modifierGroups: { elements: [{ id: 'MEAT' }, { id: 'SALSA' }] } };
const modifiers = new Map([
  ['CARNITAS', { name: 'Carnitas (Pork)', groupId: 'MEAT', available: true }],
  ['VERDE', { name: 'Salsa Verde', groupId: 'SALSA', available: true }]
]);
const groups = new Map([
  ['MEAT', { name: 'Meat Choice', min: 1, offered: 1 }],
  ['SALSA', { name: 'Salsa', min: 0, offered: 1 }]
]);

check('plate with carnitas', checkRequired(plate, ['CARNITAS'], modifiers, groups), null);
check('plate with carnitas and salsa', checkRequired(plate, ['CARNITAS', 'VERDE'], modifiers, groups), null);
check('plate with no meat', checkRequired(plate, [], modifiers, groups), 'Please pick a meat for the Street Taco\'s Plate.');
check('plate with only salsa', checkRequired(plate, ['VERDE'], modifiers, groups), 'Please pick a meat for the Street Taco\'s Plate.');

// A drink with no groups is untouched.
check('drink', checkRequired({ name: 'Water Bottle' }, [], modifiers, groups), null);

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
