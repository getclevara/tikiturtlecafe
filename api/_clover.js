// Shared Clover helpers. Server side only.
//
// Nothing in this file may ever be imported by browser code: it reads the
// merchant API token out of the environment. The only Clover value the browser
// is allowed to see is the ecommerce public key, which is public by design.

const HOSTS = {
  production: {
    platform: 'https://api.clover.com',
    ecomm: 'https://scl.clover.com',
    tokens: 'https://token.clover.com'
  },
  sandbox: {
    platform: 'https://apisandbox.dev.clover.com',
    ecomm: 'https://scl-sandbox.dev.clover.com',
    tokens: 'https://token-sandbox.dev.clover.com'
  }
};

export function cloverEnv() {
  const name = (process.env.CLOVER_ENV || 'sandbox').toLowerCase();
  return HOSTS[name] ? name : 'sandbox';
}

export function hosts() {
  return HOSTS[cloverEnv()];
}

export function merchantId() {
  return process.env.CLOVER_MERCHANT_ID || '';
}

export function hasToken() {
  return Boolean(process.env.CLOVER_API_TOKEN && merchantId());
}

// Orders only reach the kitchen when the interlock is explicitly on. A missing
// or malformed value fails closed, so deploying this code cannot by itself
// start injecting tickets into the POS.
export function ordersEnabled() {
  return process.env.CLOVER_ORDERS_ENABLED === 'true';
}

export async function cloverFetch(path, options = {}) {
  const token = process.env.CLOVER_API_TOKEN;
  if (!token) throw new CloverError('CLOVER_API_TOKEN is not set', 503);

  const url = `${hosts().platform}${path}`;
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(options.headers || {})
    }
  });

  const body = await res.text();
  if (!res.ok) {
    // Never echo the response body straight out to the caller: Clover error
    // payloads can repeat request headers. Only Clover's own one-line reason
    // is kept, and it goes to the server log, never to the customer.
    // Clover's 400s do not always use a "message" field, so keep a short,
    // scrubbed slice of whatever it sent. Server log only.
    const reason = String(body || '')
      .replace(/Bearer\s+[\w.-]+/gi, 'Bearer [hidden]')
      .replace(/\s+/g, ' ')
      .slice(0, 400);
    throw new CloverError(
      `Clover responded ${res.status} for ${path}${reason ? `: ${reason}` : ''}`,
      res.status === 401 ? 503 : 502
    );
  }
  try {
    return body ? JSON.parse(body) : null;
  } catch {
    throw new CloverError(`Clover returned a non-JSON body for ${path}`, 502);
  }
}

export class CloverError extends Error {
  constructor(message, status = 500) {
    super(message);
    this.status = status;
  }
}

// Clover inventory holds a lot that has no business on a customer menu:
// bookkeeping tokens, retired items, one-off rung-up amounts.
const NAME_DENYLIST = [
  /^</,                       // <IMPORTANT-CASH-DISCOUNT-TOKEN> and friends
  /^(misc|open|custom)\b/i,
  /\btest\b/i,
  /^\s*$/,
  // Prep and bulk rows that live in inventory for the kitchen's sake and have
  // no business on a customer menu.
  /^\d+\s*lb\.?\s/i,          // "1lb. Lettuce"
  /^lettuce$/i,
  /^refill\b/i                 // a refill needs you standing at the counter
];

export function isSellable(item) {
  if (!item || !item.name) return false;
  if (item.hidden === true) return false;
  if (item.deleted === true) return false;
  if (typeof item.price !== 'number' || item.price <= 0) return false;
  return !NAME_DENYLIST.some((re) => re.test(item.name));
}

export const centsToDollars = (cents) => Math.round(cents) / 100;

// Clover gives an item two switches and both move the register and the
// website together: "In stock" marks it sold out everywhere, "Show on POS"
// takes it off the register as well. Neither says "we are still selling this
// at the counter, just not online", and the item screen has no online
// on/off of its own: the only per-item online fields are the online name and
// description.
//
// So that third state rides on a Clover CATEGORY named "Not Online". A
// category is grouping and reporting only, so selling is untouched. Put the
// item in it and this side drops it from online ordering while the counter
// carries on as normal; take it out and the website has it back.
//
// Clover labels are read here too, for anyone who reaches for those first,
// but a label is not the thing to use: on the item screen labels sit under
// "Order printing" and decide which printer a ticket goes to, so one on an
// item can send its kitchen ticket to the wrong place or nowhere.
const OFFLINE_NAMES = [
  'not online',
  'no online',
  'online off',
  'off online',
  'hide online',
  'counter only',
  'in store only',
  'in-store only'
];

const normalize = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();

export function isCounterOnly(item) {
  const names = [
    ...(item?.tags?.elements || []),
    ...(item?.categories?.elements || [])
  ].map((x) => normalize(x?.name));
  return names.some((n) => OFFLINE_NAMES.includes(n));
}

// How many choices a modifier group needs, as the website enforces it.
//
// Clover's own minimum stands, except a meat or protein choice is always
// required online: "Meat Choice" on the taco plate is minimum 0 in Clover,
// which let a plate go to the kitchen with no meat on it. This only changes
// the website. The register keeps Clover's setting, so the counter is not
// forced into a choice it does not want.
const MEAT_GROUP = /\b(meat|protein)\b/i;

export function groupMinimum(group) {
  const clover = Number(group?.minRequired) || 0;
  return MEAT_GROUP.test(String(group?.name || '')) ? Math.max(1, clover) : clover;
}
