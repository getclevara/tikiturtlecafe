// The card guards, checked without touching Clover.
//
// Everything here runs before any network call, which is the point: these
// are the checks that decide whether a card is charged at all, and they have
// to be right without a sandbox merchant to try them against.
//
//   node test/pay-guard.test.mjs

import assert from 'node:assert/strict';

const ENV_KEYS = [
  'CLOVER_PAY_ENABLED',
  'CLOVER_ECOMM_PUBLIC_KEY',
  'CLOVER_ECOMM_PRIVATE_TOKEN',
  'CLOVER_MERCHANT_ID',
  'CLOVER_ENV'
];

function setEnv(values) {
  for (const k of ENV_KEYS) delete process.env[k];
  Object.assign(process.env, values);
}

// Re-imported per case: the module reads the environment at call time, but a
// cache-busting query keeps each case honestly independent.
async function load() {
  return import(`../api/_pay.js?t=${Math.random()}`);
}

const ON = {
  CLOVER_PAY_ENABLED: 'true',
  CLOVER_ECOMM_PUBLIC_KEY: 'pk_test',
  CLOVER_ECOMM_PRIVATE_TOKEN: 'sk_test',
  CLOVER_MERCHANT_ID: 'J7V41HE8XDP11',
  CLOVER_ENV: 'sandbox'
};

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  pass  ${name}`);
  } catch (err) {
    failures += 1;
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

// If fetch is ever reached in these cases the guard above it did not fire,
// so make that a loud failure rather than a silent network call.
const realFetch = globalThis.fetch;
globalThis.fetch = () => { throw new Error('a guard let the request through to Clover'); };

await check('off by default: no flag, no keys', async () => {
  setEnv({});
  const { payEnabled, payConfigured } = await load();
  assert.equal(payConfigured(), false);
  assert.equal(payEnabled(), false);
});

await check('keys alone do not switch it on', async () => {
  setEnv({ ...ON, CLOVER_PAY_ENABLED: 'false' });
  const { payEnabled, payConfigured } = await load();
  assert.equal(payConfigured(), true, 'keys are present');
  assert.equal(payEnabled(), false, 'but the flag is off');
});

await check('flag alone does not switch it on', async () => {
  setEnv({ CLOVER_PAY_ENABLED: 'true' });
  const { payEnabled } = await load();
  assert.equal(payEnabled(), false);
});

await check('the flag must be exactly "true"', async () => {
  for (const v of ['TRUE', '1', 'yes', 'True', '']) {
    setEnv({ ...ON, CLOVER_PAY_ENABLED: v });
    const { payEnabled } = await load();
    assert.equal(payEnabled(), false, `"${v}" must not enable payment`);
  }
});

await check('browser never sees the private token', async () => {
  setEnv(ON);
  const { publicPayConfig } = await load();
  const cfg = publicPayConfig();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.publicKey, 'pk_test');
  assert.equal(JSON.stringify(cfg).includes('sk_test'), false);
  assert.match(cfg.sdk, /^https:\/\/checkout\./);
});

await check('config says nothing at all when payment is off', async () => {
  setEnv({});
  const { publicPayConfig } = await load();
  assert.deepEqual(publicPayConfig(), { enabled: false });
});

await check('no charge attempted while payment is off', async () => {
  setEnv({});
  const { chargeOrder } = await load();
  const out = await chargeOrder({ orderId: 'X', cardToken: 'clv_ok', amountCents: 1560 });
  assert.equal(out.paid, false);
  assert.equal(out.skipped, true);
});

await check('a token that is not Clover’s is refused', async () => {
  setEnv(ON);
  const { chargeOrder } = await load();
  for (const token of [undefined, '', 'tok_visa', 'clv', 'nope_clv_123']) {
    const out = await chargeOrder({ orderId: 'X', cardToken: token, amountCents: 1560 });
    assert.equal(out.paid, false, `token ${JSON.stringify(token)} must be refused`);
  }
});

await check('a nonsense amount is refused before any charge', async () => {
  setEnv(ON);
  const { chargeOrder } = await load();
  for (const amount of [0, -100, 15.6, NaN, undefined, '1560']) {
    const out = await chargeOrder({ orderId: 'X', cardToken: 'clv_ok', amountCents: amount });
    assert.equal(out.paid, false, `amount ${JSON.stringify(amount)} must be refused`);
  }
});

await check('client ip is read from the front of the proxy chain', async () => {
  setEnv(ON);
  const { clientIp } = await load();
  assert.equal(clientIp({ headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }), '203.0.113.7');
  assert.equal(clientIp({ headers: { 'x-real-ip': '198.51.100.4' } }), '198.51.100.4');
  assert.equal(clientIp({ headers: {} }), '0.0.0.0');
  // Header is attacker controlled, so anything odd becomes the placeholder
  // rather than being passed through into an outbound request.
  assert.equal(clientIp({ headers: { 'x-forwarded-for': 'drop table orders' } }), '0.0.0.0');
});

globalThis.fetch = realFetch;

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
