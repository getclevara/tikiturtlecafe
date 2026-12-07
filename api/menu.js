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
  { match: /daily special|special/i, id: 'daily-special', name: "Today's Plate", image: '/IMG_9633.jpg', blurb: 'Hot plates, Monday to Friday, 10 AM to 2 PM.' },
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
    cloverFetch(`/v3/merchants/${mId}/items?expand=categories%2CmodifierGroups&limit=1000`),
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
    .map((spec) => byBucket.get(spec.id))
    .filter(Boolean)
    .filter((c) => c.items.length > 0);

  return { source: 'clover', currency: 'USD', modifierGroups, categories };
}

async function fixtureMenu() {
  const url = new URL('../data/menu-fixture.json', import.meta.url);
  return JSON.parse(await readFile(url, 'utf8'));
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    if (cache.payload && Date.now() - cache.at < CACHE_MS) {
      return res.status(200).json({ ...cache.payload, cached: true });
    }

    const menu = hasToken() ? await liveMenu() : await fixtureMenu();
    const payload = {
      ...menu,
      environment: cloverEnv(),
      ordering: hasToken(),
      cardFeeNote: 'Online prices include the 4% card fee. Pay cash at the cafe and the price drops.',
      special: await specialsPlan(),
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
