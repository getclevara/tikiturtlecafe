// GET /api/menu
//
// Returns the ordering menu as one normalized payload, read live from the
// merchant's own Clover inventory so the cafe keeps editing the menu in
// exactly one place. Without a token it serves the committed fixture.
//
// Clover publishes no API for the curated online menu, but it does not need
// to: the cafe already encodes the whole thing in two item flags.
//
//   hidden  = false  this is on the board right now
//   available = true   we can still make it
//
// Neither of those can say "still selling it at the counter, just not
// online", so that one rides on a Clover label. See isCounterOnly.
//
// 227 inventory rows collapse to the handful the hosted ordering page shows
// by reading nothing but those two flags and the category. The week's plates
// carry the weekday in the item name ("Tuesday Special - Street Taco's
// Plate"), which is what binds a dish to a day. Nothing is hand maintained
// on this side.

import { readFile } from 'node:fs/promises';
import { calendarDays, specialsMeta, dishKey, upcomingClosures } from './_specials.js';
import {
  cloverFetch,
  merchantId,
  hasToken,
  isSellable,
  isCounterOnly,
  centsToDollars,
  cloverEnv,
  CloverError
} from './_clover.js';
import { publicPayConfig, payEnabled } from './_pay.js';
import { stockToday, todaysCaps } from './_stock.js';
import { groupMinimum } from './_clover.js';

const CACHE_MS = 5 * 60 * 1000;
// On a day with quantity limits the menu goes stale much faster: "Only 3
// left" five minutes late is a promise the cafe cannot keep. The order
// itself always counts fresh, so this only decides how current the page is.
const STOCK_CACHE_MS = 60 * 1000;
let cache = { at: 0, payload: null };

// Clover categories we are willing to publish, mapped onto how the page reads.
// Anything in inventory that is not in a listed category stays off the
// website: that is where the catering platters, the contract lunch packs, the
// merch, the laundry line and the uncategorised bookkeeping rows live.
const CATEGORY_MAP = [
  // Not browsable. Collected separately and bound to a weekday, so the board
  // can never show Friday's plate on a Monday.
  { match: /daily special|special/i, id: 'daily-special', name: "Today's Plate", image: '', blurb: '', hidden: true },
  { match: /sandwich|wrap/i, id: 'sandwiches', name: 'Sandwiches & Wraps', image: '/Bbq Sandwhich.png', blurb: 'Built to order, piled with Swiss, lettuce, tomato, red onion and sprouts.' },
  { match: /salad/i, id: 'salads', name: 'Salads', image: '/IMG_2858.jpg', blurb: 'Fresh greens with housemade sourdough croutons.' },
  { match: /dessert|dole/i, id: 'treats', name: 'Dole Whip & Desserts', image: '/IMG_7841_3.jpg', blurb: 'Pineapple and vanilla spinning every day, plus a flavor of the week.' },
  { match: /smoothie/i, id: 'smoothies', name: 'Smoothies', image: '/IMG_7753.jpg', blurb: 'Every smoothie is made with our soft serve.' },
  { match: /drink/i, id: 'drinks', name: 'Drinks', image: '', blurb: '' },
  { match: /side/i, id: 'sides', name: 'Sides', image: '', blurb: '' }
];

function bucketFor(categoryNames) {
  for (const spec of CATEGORY_MAP) {
    if (categoryNames.some((n) => spec.match.test(n))) return spec;
  }
  return null;
}

// "Tuesday Special - Street Taco's Plate" -> { weekday: 2, dish: "Street
// Taco's Plate" }. The cafe has typed "Speical" and "Tuesday - Fish Tacos"
// often enough that both have to parse. A row with no weekday and no dash is
// not a day's plate: it is a bowl or side that runs alongside one, and it is
// handled separately.
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const SPECIAL_NAME = /^\s*(sun|mon|tues|wednes|thurs|fri|satur)day\s*(?:specials?|speicals?)?\s*[-–—:]\s*(.+?)\s*$/i;

export function parseSpecialName(name) {
  const m = SPECIAL_NAME.exec(String(name || ''));
  if (!m) return null;
  const weekday = WEEKDAYS.indexOf(`${m[1].toLowerCase()}day`);
  if (weekday < 0) return null;
  // Clover names carry stray double spaces ("Shoyu  Chicken").
  const dish = m[2].replace(/\s+/g, ' ').trim();
  return dish ? { weekday, dish } : null;
}

// Clover adds Hawaii GE on top of the item price at the register, so the
// page has to show it or the customer is quoted one number and charged
// another. Read from Clover, never hardcoded, so a rate change made in the
// dashboard carries through on its own.
//
// Clover stores a rate as percent times 100,000: 4.712% is 471200. An item
// either uses the merchant's default rates or its own list.
const RATE_SCALE = 10000000;

function defaultTaxRates(taxes) {
  return (taxes?.elements || [])
    .filter((t) => t && t.isDefault && !t.deleted && Number(t.rate) > 0)
    .reduce((sum, t) => sum + Number(t.rate), 0);
}

export function itemTaxRate(item, defaultRate) {
  const own = item?.taxRates?.elements;
  const raw = item?.defaultTaxRates === false
    ? (own || []).reduce((sum, t) => sum + (Number(t?.rate) || 0), 0)
    : defaultRate;
  return Math.round((raw / RATE_SCALE) * 1e6) / 1e6;
}

// `left` maps a capped item's id to how many can still be sold today (see
// _stock.js). Anything not in it has no limit.
async function liveMenu(left = new Map()) {
  const mId = merchantId();
  const [items, groups, taxes] = await Promise.all([
    cloverFetch(`/v3/merchants/${mId}/items?expand=categories%2CmodifierGroups%2Ctags%2CtaxRates&limit=1000`),
    cloverFetch(`/v3/merchants/${mId}/modifier_groups?expand=modifiers&limit=200`),
    cloverFetch(`/v3/merchants/${mId}/tax_rates?limit=100`)
  ]);
  const defaultTax = defaultTaxRates(taxes);

  const modifierGroups = {};
  for (const g of groups?.elements || []) {
    const group = {
      name: g.name,
      required: groupMinimum(g) > 0,
      min: groupMinimum(g),
      max: g.maxAllowed || 0,
      modifiers: (g.modifiers?.elements || [])
        .filter((m) => m && m.name)
        // Switched off in Clover means it is not on offer. Without this the
        // page keeps selling a meat the kitchen is not cooking.
        .filter((m) => m.available !== false && m.hidden !== true)
        .map((m) => ({ id: m.id, name: m.name, price: centsToDollars(m.price || 0) }))
    };
    if (group.modifiers.length) modifierGroups[g.id] = group;
  }

  const byBucket = new Map();
  for (const item of items?.elements || []) {
    if (!isSellable(item)) continue;
    const categoryNames = (item.categories?.elements || []).map((c) => c.name || '');
    const spec = bucketFor(categoryNames);
    if (!spec) continue;

    if (!byBucket.has(spec.id)) {
      byBucket.set(spec.id, { id: spec.id, name: spec.name, blurb: spec.blurb, image: spec.image, items: [] });
    }
    // A capped item that has sold its day's count is sold out, whatever its
    // Clover switch says.
    const stockLeft = left.has(item.id) ? left.get(item.id) : null;
    byBucket.get(spec.id).items.push({
      id: item.id,
      name: item.name,
      description: item.alternateName || '',
      price: centsToDollars(item.price),
      available: item.available !== false && (stockLeft === null || stockLeft > 0),
      stockLeft,
      counterOnly: isCounterOnly(item),
      taxRate: itemTaxRate(item, defaultTax),
      modifierGroups: (item.modifierGroups?.elements || []).map((g) => g.id).filter((id) => modifierGroups[id])
    });
  }

  const categories = CATEGORY_MAP
    .map((spec) => {
      const bucket = byBucket.get(spec.id);
      if (bucket) bucket.hidden = Boolean(spec.hidden);
      return bucket;
    })
    .filter(Boolean)
    .filter((c) => c.items.length > 0);

  return { source: 'clover', currency: 'USD', modifierGroups, categories };
}

async function fixtureMenu() {
  const url = new URL('../data/menu-fixture.json', import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

// Builds the orderable board: every open weekday from today out to the
// horizon, each one carrying whatever Clover says is on it.
//
//   open      a plate is on the board and can still be made
//   soldout   it is on the board but marked out of stock in Clover
//   instore   the cafe is serving it, but not taking it online today
//   unposted  next week is not up yet, so there is nothing to promise
export function buildBoard(specialItems, meta, now) {
  const fee = 1 + (meta.cardFeeRate || 0);
  const cashOf = (p) => Math.round((p / fee) * 100) / 100;

  // Group the week's plates by the weekday printed in their Clover name.
  const byWeekday = new Map();
  const anyDay = [];
  for (const item of specialItems) {
    const parsed = parseSpecialName(item.name);
    const dish = parsed ? parsed.dish : item.name;
    const key = dishKey(dish);
    const option = {
      itemId: item.id,
      name: dish,
      note: meta.notes[key] || '',
      image: meta.photos[key] || '',
      price: item.price,
      cashPrice: cashOf(item.price),
      available: item.available,
      stockLeft: Number.isInteger(item.stockLeft) ? item.stockLeft : null,
      counterOnly: item.counterOnly === true,
      taxRate: item.taxRate || 0,
      modifierGroups: item.modifierGroups
    };
    if (!parsed) { anyDay.push(option); continue; }
    if (!byWeekday.has(parsed.weekday)) byWeekday.set(parsed.weekday, []);
    byWeekday.get(parsed.weekday).push(option);
  }

  // Biggest plate first: that is the headline, the rest are smaller sizes.
  for (const list of byWeekday.values()) list.sort((a, b) => b.price - a.price);
  anyDay.sort((a, b) => b.price - a.price);

  const board = calendarDays(now, meta.closedDates || {}).map((day) => {
    // A Clover item names a weekday, not a date, so it only speaks for the
    // week it was put up on.
    const options = day.thisWeek ? (byWeekday.get(day.weekday) || []) : [];
    // Whatever a customer can actually order leads. Failing that, say what is
    // on the board and why it cannot be ordered, rather than going quiet.
    const lead = options.find((o) => o.available && !o.counterOnly)
      || options.find((o) => o.available)
      || options[0]
      || null;
    if (!lead) {
      return {
        ...day,
        status: 'unposted',
        name: '',
        note: '',
        image: '',
        price: null,
        cashPrice: null,
        itemId: null,
        stockLeft: null,
        modifierGroups: [],
        options: [],
        orderable: false,
        soldOut: false,
        posted: false
      };
    }
    return {
      ...day,
      status: !lead.available ? 'soldout' : lead.counterOnly ? 'instore' : 'open',
      name: lead.name,
      note: lead.note,
      image: lead.image,
      price: lead.price,
      cashPrice: lead.cashPrice,
      itemId: lead.itemId,
      stockLeft: lead.stockLeft,
      modifierGroups: lead.modifierGroups,
      options,
      orderable: lead.available && !lead.counterOnly,
      soldOut: !lead.available,
      counterOnly: lead.counterOnly,
      posted: true
    };
  });

  // Bowls the kitchen keeps on whatever day it likes. They carry no weekday
  // in Clover, so they ride alongside every posted day rather than claiming
  // one.
  return { board, anytime: anyDay.filter((o) => o.available && !o.counterOnly) };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    if (req.query && req.query.audit && hasToken()) {
      return res.status(200).json(await inventoryAudit());
    }

    const meta = await specialsMeta();
    const capped = todaysCaps(meta.dailyLimits).size > 0;
    if (cache.payload && Date.now() - cache.at < (capped ? STOCK_CACHE_MS : CACHE_MS)) {
      return res.status(200).json({ ...cache.payload, cached: true });
    }

    // Today's sales against today's caps. If Clover's orders will not load,
    // the menu still shows; the capped items just carry no count, and the
    // order endpoint counts again for itself and refuses if it cannot.
    let left = new Map();
    if (hasToken() && capped) {
      try {
        left = await stockToday(merchantId(), meta.dailyLimits, { payEnabled: payEnabled() });
      } catch (err) {
        console.error('[stock] could not count today\'s sales for the menu', err?.message || err);
      }
    }

    const menu = hasToken() ? await liveMenu(left) : await fixtureMenu();

    // Pull the specials out of the browsable menu and bind them to the days.
    const specialBucket = menu.categories.find((c) => c.id === 'daily-special');
    const allSpecials = specialBucket ? specialBucket.items : [];
    // The board still names a counter-only plate, but it must not reach the
    // cart, so the orderable catalogue the page works from leaves it out.
    const specialItems = allSpecials.filter((i) => !i.counterOnly);

    // Everywhere else, an item Clover has marked unavailable is a retired row,
    // not something that sold out at lunch: inventory holds a hundred of them.
    // Clover's own hosted page drops them, so this does too. The day's plate
    // is the one place a sold out item still gets shown, because there the
    // customer needs to be told the kitchen cannot make it today. A capped
    // item that has sold its day's count is the other: it is not retired,
    // so it stays on the menu marked sold out rather than vanishing.
    const categories = menu.categories
      .filter((c) => c.id !== 'daily-special')
      .map((c) => ({ ...c, items: c.items.filter((i) => (i.available || i.stockLeft === 0) && !i.counterOnly) }))
      .filter((c) => c.items.length > 0);

    const { board: days, anytime } = buildBoard(allSpecials, meta, new Date());

    const payload = {
      ...menu,
      categories,
      specialItems,
      special: {
        fallbackImage: meta.fallbackImage,
        doleWhip: meta.doleWhip,
        servedFrom: meta.servedFrom,
        servedTo: meta.servedTo,
        horizonDays: 7,
        days,
        closures: upcomingClosures(new Date(), meta.closedDates),
        anytime
      },
      environment: cloverEnv(),
      ordering: hasToken(),
      payment: publicPayConfig(),
      cardFeeNote: 'Online prices include the 4% card fee. Pay cash at the cafe and the price drops.',
      generatedAt: new Date().toISOString()
    };

    cache = { at: Date.now(), payload };
    return res.status(200).json(payload);
  } catch (err) {
    const status = err instanceof CloverError ? err.status : 500;
    // Falling back beats showing a customer an empty menu.
    try {
      const fallback = await fixtureMenu();
      const meta = await specialsMeta();
      return res.status(200).json({
        ...fallback,
        ordering: false,
        degraded: true,
        special: {
          fallbackImage: meta.fallbackImage,
          doleWhip: meta.doleWhip,
          servedFrom: meta.servedFrom,
          servedTo: meta.servedTo,
          horizonDays: 7,
          days: buildBoard([], meta, new Date()).board,
          anytime: []
        },
        generatedAt: new Date().toISOString()
      });
    } catch {
      return res.status(status).json({ error: 'Menu is unavailable right now.' });
    }
  }
}

// Read only. Clover publishes no endpoint for the curated online menu, so
// this is how the flags that stand in for one get checked against reality.
async function inventoryAudit() {
  const mId = merchantId();
  const [items, cats, groups] = await Promise.all([
    cloverFetch(`/v3/merchants/${mId}/items?expand=categories%2CitemStock%2Ctags&limit=1000`),
    cloverFetch(`/v3/merchants/${mId}/categories?limit=200`),
    cloverFetch(`/v3/merchants/${mId}/modifier_groups?expand=modifiers&limit=200`)
  ]);
  return {
    modifierGroups: (groups?.elements || []).map((g) => ({
      id: g.id,
      name: g.name,
      minRequired: g.minRequired || 0,
      maxAllowed: g.maxAllowed || 0,
      modifiers: (g.modifiers?.elements || []).map((m) => ({
        id: m.id,
        name: m.name,
        price: centsToDollars(m.price || 0),
        available: m.available,
        hidden: m.hidden
      }))
    })),
    itemCount: (items?.elements || []).length,
    categories: (cats?.elements || []).map((c) => ({ id: c.id, name: c.name, sortOrder: c.sortOrder })),
    items: (items?.elements || []).map((i) => ({
      id: i.id,
      name: i.name,
      price: centsToDollars(i.price || 0),
      hidden: i.hidden === true,
      available: i.available !== false,
      stock: i.itemStock ? i.itemStock.quantity : null,
      categories: (i.categories?.elements || []).map((c) => c.name),
      labels: (i.tags?.elements || []).map((t) => t.name),
      counterOnly: isCounterOnly(i)
    }))
  };
}
