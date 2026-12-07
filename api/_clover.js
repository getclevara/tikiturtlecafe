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
    // payloads can repeat request headers.
    throw new CloverError(`Clover responded ${res.status} for ${path}`, res.status === 401 ? 503 : 502);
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
