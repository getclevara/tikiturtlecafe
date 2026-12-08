// Charges a card against an order that already exists in Clover.
//
// The site used to be order ahead and pay at pickup. That puts a step on the
// crew every single ticket: somebody has to ring up each online order at the
// counter or the cafe cooked for free. So the card is charged at the moment
// the order is placed, and the ticket only prints once the money is taken.
//
// No card number ever reaches this code. Clover's hosted iframe collects the
// card in its own domain and hands the browser a single-use "clv_" token;
// that token is all we forward. The site stays out of PCI scope.
//
// Shape of the call is from Clover's own reference for POST
// /v1/orders/{orderId}/pay (docs.clover.com/dev/reference/postordersidpay):
// a successful call returns the ORDER object with status "paid", a charge
// id, and the card's brand and last four.
//
// Two things the docs do not settle, handled defensively below:
//   1. They name the production host only for sandbox, so the production
//      ecommerce host is overridable with CLOVER_ECOMM_HOST.
//   2. They disagree on whether this endpoint's bearer token is the
//      Ecommerce private token or the platform API token, so a 401 retries
//      once with the other one and says which worked.

import { hosts, cloverEnv, merchantId } from './_clover.js';

const SDK = {
  production: 'https://checkout.clover.com/sdk.js',
  sandbox: 'https://checkout.sandbox.dev.clover.com/sdk.js'
};

function privateToken() {
  return process.env.CLOVER_ECOMM_PRIVATE_TOKEN || '';
}

function publicKey() {
  return process.env.CLOVER_ECOMM_PUBLIC_KEY || '';
}

export function payConfigured() {
  return Boolean(publicKey() && privateToken());
}

// Same fail-closed interlock as ordering. Taking money needs its own switch:
// deploying this code must not by itself start charging cards, and flipping
// it off has to put the cafe back on pay at pickup without a code change.
export function payEnabled() {
  return process.env.CLOVER_PAY_ENABLED === 'true' && payConfigured();
}

// The only payment values the browser is allowed to see. The ecommerce
// public key is public by design: it can do nothing but tokenize a card.
export function publicPayConfig() {
  if (!payEnabled()) return { enabled: false };
  return {
    enabled: true,
    publicKey: publicKey(),
    merchantId: merchantId(),
    sdk: SDK[cloverEnv()] || SDK.sandbox
  };
}

function ecommHost() {
  return process.env.CLOVER_ECOMM_HOST || hosts().ecomm;
}

// Clover's decline messages are written for customers, so the card ones are
// worth passing through. Everything else gets a generic line: an API or
// authentication error is our problem, not something to explain at checkout.
function customerMessage(error) {
  const type = String(error?.type || '');
  const raw = String(error?.message || '').trim();
  if (type === 'card_error' && raw && raw.length < 160) return raw;
  if (type === 'card_error') return 'Your card was declined. Please try another card.';
  return 'We could not take that payment. Please try again, or call the cafe at (808) 935-8534.';
}

async function postPay(token, { orderId, cardToken, amountCents, email, clientIp }) {
  const res = await fetch(`${ecommHost()}/v1/orders/${encodeURIComponent(orderId)}/pay`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      // Required by Clover on ecommerce calls: the browser's IP, not ours.
      'x-forwarded-for': clientIp || '0.0.0.0',
      'User-Agent': 'TikiTurtleCafe/1.0 (+https://tikiturtlehi.com)',
      // The order id is already unique per order and we pay each one once,
      // so this makes a retried request safe to send.
      'idempotency-key': `order-${orderId}`
    },
    body: JSON.stringify({
      source: cardToken,
      amount: amountCents,
      currency: 'usd',
      ecomind: 'ecom',
      ...(email ? { email } : {})
    })
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

// Returns { paid, chargeId, brand, last4, authCode, refNum, amountPaid,
// message }. Never throws: the caller has an order sitting in Clover and
// needs a decision, not an exception.
export async function chargeOrder(args) {
  if (!payEnabled()) return { paid: false, message: 'Card payment is not switched on.', skipped: true };
  if (!args?.cardToken || !String(args.cardToken).startsWith('clv_')) {
    return { paid: false, message: 'That card did not go through. Please re-enter it.' };
  }
  if (!Number.isInteger(args.amountCents) || args.amountCents <= 0) {
    return { paid: false, message: 'We could not work out the total. Please call the cafe at (808) 935-8534.' };
  }

  let attempt;
  try {
    attempt = await postPay(privateToken(), args);
    // The docs name two different tokens for this endpoint. A 401 means
    // nothing was charged, so trying the other one cannot double charge.
    if ((attempt.status === 401 || attempt.status === 403) && process.env.CLOVER_API_TOKEN) {
      const retry = await postPay(process.env.CLOVER_API_TOKEN, args);
      if (retry.status < 400) {
        console.warn('[pay] ecommerce private token was rejected; the platform API token authenticated. Fix CLOVER_ECOMM_PRIVATE_TOKEN.');
        attempt = retry;
      }
    }
  } catch {
    return { paid: false, message: 'We could not reach the card network. Please try again.' };
  }

  if (attempt.status >= 400 || !attempt.json) {
    const error = attempt.json?.error;
    // Logged, not returned: Clover error bodies can echo request headers.
    console.error('[pay] Clover declined or errored', {
      status: attempt.status,
      type: error?.type || null,
      code: error?.code || null,
      declineCode: error?.decline_code || null
    });
    return {
      paid: false,
      declined: error?.type === 'card_error',
      message: customerMessage(error)
    };
  }

  const order = attempt.json;
  const amountPaid = Number(order.amount_paid);
  const settled = order.status === 'paid' && Number.isFinite(amountPaid) && amountPaid >= args.amountCents;

  if (!settled) {
    console.error('[pay] payment did not settle in full', {
      status: order.status || null,
      amountPaid: Number.isFinite(amountPaid) ? amountPaid : null,
      expected: args.amountCents
    });
    return {
      paid: false,
      message: 'That payment did not go all the way through. Nothing has been charged twice. Please call the cafe at (808) 935-8534.'
    };
  }

  return {
    paid: true,
    chargeId: order.charge || null,
    brand: order.source?.brand || null,
    last4: order.source?.last4 || null,
    authCode: order.auth_code || null,
    refNum: order.ref_num || null,
    amountPaid
  };
}

// Vercel puts the real client IP at the head of x-forwarded-for. Anything
// after it is a proxy hop, and the header is attacker-controllable, so this
// is only ever passed through to Clover, never trusted for a decision.
export function clientIp(req) {
  const raw = req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || '';
  const first = String(raw).split(',')[0].trim();
  return /^[0-9a-fA-F:.]{3,45}$/.test(first) ? first : '0.0.0.0';
}
