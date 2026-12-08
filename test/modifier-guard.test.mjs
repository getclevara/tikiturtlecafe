import { checkModifiers } from '/Users/binilchacko/Documents/tikiturtlecafe/api/order.js';

// Shaped from the real register, read tonight from /api/menu?audit=1.
const modifiers = new Map([
  ['S9H5M48ZC534P', { name: 'Carnitas (Pork)',  groupId: 'MEAT',  available: true  }],
  ['D0J79G2RAVRRY', { name: 'Birria',           groupId: 'MEAT',  available: false }],
  ['N4JN4JEZJ8PTY', { name: 'Shredded Chicken', groupId: 'MEAT',  available: false }],
  ['Q0XK63RVNQ3SG', { name: 'Salsa',            groupId: 'SAUCE', available: true  }],
  ['KQ3N40FR40S4T', { name: 'Ham',              groupId: 'DELI',  available: true  }]
]);
const tacoPlate = { name: "Tuesday Special - Street Taco's Plate",
  modifierGroups: { elements: [{ id: 'MEAT' }, { id: 'SAUCE' }] } };

const cases = [
  ['carnitas plus salsa, both on',   ['S9H5M48ZC534P', 'Q0XK63RVNQ3SG'], null],
  ['no modifiers at all',            [],                                 null],
  ['birria, switched off tonight',   ['D0J79G2RAVRRY'],                  'refuse'],
  ['shredded chicken, switched off', ['N4JN4JEZJ8PTY'],                  'refuse'],
  ['ham, real but wrong item',       ['KQ3N40FR40S4T'],                  'refuse'],
  ['invented id',                    ['ZZZZZZZZZZZZZ'],                  'refuse'],
  ['one good one bad',               ['S9H5M48ZC534P', 'D0J79G2RAVRRY'], 'refuse']
];

let bad = 0;
for (const [label, ids, want] of cases) {
  const got = checkModifiers(tacoPlate, ids, modifiers);
  const ok = want === null ? got === null : got !== null;
  if (!ok) bad++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label.padEnd(32)} ${got || 'allowed'}`);
}
console.log(bad ? `\n${bad} FAILED` : '\nall passed');
