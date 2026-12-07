// GET /api/menu
//
// Returns the ordering menu as one normalized payload. When a Clover API token
// is configured it is read live from the merchant's own inventory, so the cafe
// keeps editing the menu in exactly one place: Clover. Without a token it
// serves the committed fixture, which lets the whole ordering experience be
// built and reviewed before any credential exists.

import { readFile } from 'node:fs/promises';
import { specialsPlan } from './_specials.js';
import {
  cloverFetch,
  merchantId,
  hasToken,
  isSellable,
  centsToDollars,
  cloverEnv,
  CloverError
} from './_clover.js';

const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, payload: null };

// Clover categories we are willing to publish, mapped onto how the page reads.
// Anything in inventory that is not in a listed category stays off the website.
const CATEGORY_MAP = [
  // Not browsable. Collected separately and matched to the day's plate, so
  // the board can never show Friday's special on a Monday.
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

async function liveMenu() {
  const mId = merchantId();
  const [items, groups] = await Promise.all([
    cloverFetch(`/v3/merchants/${mId}/items?expand=categories%2CmodifierGroups%2Ctags%2CitemStock&limit=1000`),
    cloverFetch(`/v3/merchants/${mId}/modifier_groups?expand=modifiers&limit=200`)
  ]);

  const modifierGroups = {};
  for (const g of groups?.elements || []) {
    modifierGroups[g.id] = {
      name: g.name,
      required: (g.minRequired || 0) > 0,
      min: g.minRequired || 0,
      max: g.maxAllowed || 0,
      modifiers: (g.modifiers?.elements || [])
        .filter((m) => m && m.name)
        .map((m) => ({ id: m.id, name: m.name, price: centsToDollars(m.price || 0) }))
    };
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
    byBucket.get(spec.id).items.push({
      id: item.id,
      name: item.name,
      description: item.alternateName || '',
      price: centsToDollars(item.price),
      available: item.available !== false,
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

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Words that say where a plate sits on the calendar or how it is served, not
// what it is. Matching on them makes every special look like every other one.
const NOISE = new Set([
  'special', 'specials', 'plate', 'plates', 'bowl', 'bowls', 'combo', 'meal',
  'the', 'a', 'an', 'and', 'with', 'w', 'daily', 'of', 'our',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'
]);

// Singular and plural are the same dish. Clover says "Burger & Fries", the
// board says "Burgers & Fries", and a substring test calls that a miss.
function keyWords(name) {
  return new Set(
    String(name || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean)
      .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w))
      .filter((w) => !NOISE.has(w))
  );
}

function matchDayToItem(day, items) {
  const wantWords = keyWords(day.name);
  if (!wantWords.size) return null;

  let best = null;
  for (const item of items) {
    const haveWords = keyWords(item.name);
    if (!haveWords.size) continue;

    let shared = 0;
    wantWords.forEach((w) => { if (haveWords.has(w)) shared += 1; });
    if (!shared) continue;

    let score = (shared / Math.min(wantWords.size, haveWords.size)) * 60;

    // Price is the tie breaker name matching cannot be trusted for: Clover
    // holds a Shoyu Chicken Bowl at $8.32 beside a Shoyu Chicken plate at
    // $14.56, and only the price says which one the board means.
    if (Math.abs(item.price - day.price) < 0.011) score += 40;
    else if (Math.abs(item.price - day.price) < 1.5) score += 10;
    else score -= 25;

    if (item.available === false) score -= 5; // still offer it, but prefer stock

    if (!best || score > best.score) best = { score, item };
  }

  if (!best || best.score < 45) return null;

  // Bound, but the two names do not read the same. Worth telling someone, so
  // the board and the register can be brought into line.
  const a = squash(day.name);
  const b = squash(best.item.name);
  const exact = b.includes(a) || a.includes(b);
  return { item: best.item, nameMismatch: !exact };
}

async function inventoryAudit() {
  const mId = merchantId();
  const [items, tags, cats] = await Promise.all([
    cloverFetch(`/v3/merchants/${mId}/items?expand=categories%2Ctags%2CitemStock&limit=1000`),
    cloverFetch(`/v3/merchants/${mId}/tags?expand=items&limit=200`),
    cloverFetch(`/v3/merchants/${mId}/categories?limit=200`)
  ]);
  return {
    itemCount: (items?.elements || []).length,
    tags: (tags?.elements || []).map((t) => ({
      id: t.id, name: t.name, showInReporting: t.showInReporting,
      itemCount: (t.items?.elements || []).length
    })),
    categories: (cats?.elements || []).map((c) => ({ id: c.id, name: c.name, sortOrder: c.sortOrder })),
    items: (items?.elements || []).map((i) => ({
      id: i.id,
      name: i.name,
      price: centsToDollars(i.price || 0),
      hidden: i.hidden === true,
      available: i.available !== false,
      deleted: i.deleted === true,
      autoManage: i.autoManage === true,
      stock: i.itemStock ? i.itemStock.quantity : null,
      categories: (i.categories?.elements || []).map((c) => c.name),
      tags: (i.tags?.elements || []).map((t) => t.name)
    }))
  };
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
    if (cache.payload && Date.now() - cache.at < CACHE_MS) {
      return res.status(200).json({ ...cache.payload, cached: true });
    }

    const menu = hasToken() ? await liveMenu() : await fixtureMenu();
    const plan = await specialsPlan();

    // Pull the specials out of the browsable menu and bind them to the days.
    const specialBucket = menu.categories.find((c) => c.id === 'daily-special');
    const specialItems = specialBucket ? specialBucket.items : [];
    const categories = menu.categories.filter((c) => c.id !== 'daily-special');

    plan.days = plan.days.map((day) => {
      const hit = matchDayToItem(day, specialItems);
      const item = hit ? hit.item : null;
      return {
        ...day,
        itemId: item ? item.id : null,
        itemName: item ? item.name : null,
        nameMismatch: Boolean(hit && hit.nameMismatch),
        modifierGroups: item ? item.modifierGroups : [],
        soldOut: item ? item.available === false : false,
        orderable: Boolean(item && item.available !== false)
      };
    });

    const payload = {
      ...menu,
      categories,
      specialItems,
      special: plan,
      environment: cloverEnv(),
      ordering: hasToken(),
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
      return res.status(200).json({
        ...fallback,
        ordering: false,
        degraded: true,
        special: await specialsPlan(),
        generatedAt: new Date().toISOString()
      });
    } catch {
      return res.status(status).json({ error: 'Menu is unavailable right now.' });
    }
  }
}
