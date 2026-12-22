// POST /api/order
//
// Creates a pickup order in the cafe's Clover account, takes the card, and
// fires the ticket to the kitchen printer. No card data touches this
// function: the browser hands over a single-use Clover token and nothing
// else, which keeps the site entirely out of PCI scope.
//
// Three hard rules in here:
//   1. Prices and names are never taken from the browser. The cart arrives as
//      item ids and quantities, and every price is read back from Clover.
//   2. Nothing is written to the live POS unless CLOVER_ORDERS_ENABLED is
//      exactly "true". Otherwise the function returns the payload it would
//      have sent, so the whole flow can be exercised without printing tickets.
//   3. When card payment is on, the ticket does not print until the money is
//      taken, and an order whose card fails is voided back out of Clover.
//      The kitchen must never see a ticket nobody paid for.

import {
  cloverFetch,
  merchantId,
  hasToken,
  ordersEnabled,
  isSellable,
  isCounterOnly,
  stockLeft,
  centsToDollars,
  groupMinimum,
  CloverError
} from './_clover.js';
import { specialsPlan } from './_specials.js';
import { orderAlert, sendOrderAlert, customerConfirmation, sendCustomerConfirmation } from './_notify.js';
import { payEnabled, chargeOrder, clientIp } from './_pay.js';
import { parseSpecialName } from './menu.js';

const BULLET = '\u00b7';
const MAX_LINE_ITEMS = 40;
const MAX_QUANTITY = 20;

// Every refusal is logged with what the customer was told, so a failed
// order can be traced in the Vercel logs. No card data ever reaches here.
function bad(res, message) {
  console.warn('[order] refused 400:', message);
  return res.status(400).json({ error: message });
}

// The order itself is fine, the cafe just does not have that many left.
// A 409 so the page can tell it apart from a broken cart.
function shortStock(res, message) {
  console.warn('[order] refused 409:', message);
  return res.status(409).json({ error: message, stock: true });
}

// The cafe makes a set number of some things and the website must never
// sell more than are left. `wanted` maps an item id to how many the whole
// cart asks for (one item can be on several lines with different choices),
// `catalog` maps the id to the Clover item read back just now. Items with no
// limit are skipped; see stockLeft in _clover.js for which counts are limits.
// Returns the reason to refuse, or null.
export function checkStock(wanted, catalog) {
  for (const [itemId, qty] of wanted) {
    const item = catalog.get(itemId);
    const left = stockLeft(item);
    if (left === null || qty <= left) continue;
    const dish = parseSpecialName(item.name)?.dish || item.name;
    return left <= 0
      ? `${dish} just sold out. Please take it out of your order.`
      : `Only ${left} ${dish} left. Please lower the quantity.`;
  }
  return null;
}

// Clover's docs do not say whether an order made through the REST atomic
// order endpoint counts the stock down the way a register sale does. So the
// count is read before the order and again after it is paid:
//   unchanged       Clover did not count it, so we write the new count
//   anything else   Clover (or the counter) already moved it, leave it be
// Writing only on "unchanged" means the worst case is counting an order
// twice, which can only make the site sell fewer, never more.
// Returns the quantity to write, or null to leave Clover alone.
export function stockToWrite(before, after, qty) {
  if (!Number.isFinite(before) || !Number.isFinite(after) || !(qty > 0)) return null;
  return after === before ? after - qty : null;
}

// A browser can send any id it likes, so check each one against the
// register: it has to exist, belong to a group this item carries, and be
// something the cafe is offering. Four of the five taco meats were switched
// off on Dec 7 and nothing was stopping an order for one of them.
// Returns the reason to refuse, or null when the choices are all real.
export function checkModifiers(item, modifierIds, modifiers) {
  const itemGroups = new Set((item.modifierGroups?.elements || []).map((g) => g.id));
  for (const id of modifierIds) {
    const mod = modifiers.get(id);
    if (!mod || !itemGroups.has(mod.groupId)) {
      return `That choice is not on the menu for ${item.name}.`;
    }
    if (!mod.available) {
      return `${mod.name} is off the menu today. Please pick another option.`;
    }
  }
  return null;
}

const DAY_LABELS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// A daily plate is cooked on its own day. The pickup day is a dropdown the
// customer can change after the plate is in the cart, so nothing on the page
// stops "Tuesday Special - Street Taco's Plate" being picked up on a
// Wednesday, and the kitchen would get a taco ticket on fish day. Anything
// whose name is not a weekday plate (a sandwich, a drink) can go any day.
// Returns the reason to refuse, or null when the day is right.
export function checkSpecialDay(item, day) {
  const bound = parseSpecialName(item?.name);
  if (!bound) return null;
  const plateDay = DAY_LABELS[bound.weekday];
  if (bound.weekday !== day.weekday) {
    return `${bound.dish} is the ${plateDay} special. Change the pickup day to ${plateDay}, or take it out of your order.`;
  }
  // Clover's item says "Tuesday", not which Tuesday. This week's board is
  // the only one posted, so next Tuesday might be a different plate.
  if (!day.thisWeek) {
    return `${bound.dish} is this week's ${plateDay} special. Next week's plates are not posted yet.`;
  }
  return null;
}

// The page will not add an item until its required choices are made, but
// the page is not the only thing that can call this. A taco plate with no
// meat is a ticket the kitchen cannot cook.
// `groups` maps a group id to { name, min, offered } where offered counts the
// choices switched on today. Returns the reason to refuse, or null.
export function checkRequired(item, modifierIds, modifiers, groups) {
  for (const ref of item.modifierGroups?.elements || []) {
    const group = groups.get(ref.id);
    if (!group || group.min < 1 || group.offered < 1) continue;
    const picked = modifierIds.filter((id) => modifiers.get(id)?.groupId === ref.id).length;
    if (picked < group.min) {
      const dish = parseSpecialName(item.name)?.dish || item.name;
      return /\b(meat|protein)\b/i.test(group.name)
        ? `Please pick a meat for the ${dish}.`
        : `Please choose ${group.name} for the ${dish}.`;
    }
  }
  return null;
}

function clean(value, max = 140) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// Clover online ordering tags every ticket with an order type so the kitchen
// knows it is a pickup, the right prep time applies and the ticket prints the
// way the crew expects. API-created orders have to ask for that explicitly or
// they land untyped. Cached because order types change about never.
let orderTypeCache = { at: 0, id: null };

async function pickupOrderTypeId(mId) {
  if (orderTypeCache.id && Date.now() - orderTypeCache.at < 30 * 60 * 1000) return orderTypeCache.id;
  try {
    const types = await cloverFetch(`/v3/merchants/${mId}/order_types?limit=100`);
    // The cafe has no curbside or delivery, so those types are never used.
    // Counter pickup wins. (The Dec 8 refusals were the modifier format, not
    // this; "In-store Pickup" was tested with a real Clover order that day.)
    const list = (types?.elements || []).filter(
      (t) => t && !t.deleted && !/curb|deliver/i.test(t.label || '')
    );
    const match =
      list.find((t) => /pick\s*up|pickup|to.?go|take.?out/i.test(t.label || '')) ||
      list.find((t) => /online/i.test(t.label || '')) ||
      list[0];
    console.log('order type for web orders:', match?.label || 'none');
    orderTypeCache = { at: Date.now(), id: match?.id || null };
    return orderTypeCache.id;
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = typeof req.body === 'string' ? safeParse(req.body) : req.body;
  if (!body) return bad(res, 'Could not read the order.');

  const customerName = clean(body.customerName, 60);
  const customerPhone = clean(body.customerPhone, 25);
  const orderNote = clean(body.note, 300);
  const pickupAt = clean(body.pickupAt, 40);
  const pickupDate = clean(body.pickupDate, 10);
  const cardToken = clean(body.cardToken, 80);
  // The total the page actually showed. The card is never charged more
  // than this, whatever the register comes back with.
  const agreedCents = Number.isFinite(Number(body.agreedTotal)) ? Math.round(Number(body.agreedTotal)) : null;
  // Required: every customer gets a receipt. Checked here as well as on
  // the page, because the page is not the only thing that can call this.
  const customerEmail = clean(body.customerEmail, 120);

  if (customerName.length < 2) return bad(res, 'We need a name for the order.');
  if (customerPhone.replace(/\D/g, '').length < 10) return bad(res, 'We need a phone number we can reach you on.');
  if (!customerEmail) return bad(res, 'We need an email to send your receipt to.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customerEmail)) return bad(res, 'That email does not look right. Please check it.');

  // The pickup day has to be a day the cafe actually offers. A browser can
  // send anything, so the server decides, not the page.
  const plan = await specialsPlan();
  const day = plan.days.find((d) => d.date === pickupDate) || (pickupDate ? null : plan.days[0]);
  if (!day) return bad(res, 'We are not taking orders for that day. Please pick another pickup day.');

  const cart = Array.isArray(body.items) ? body.items : null;
  if (!cart || cart.length === 0) return bad(res, 'The cart is empty.');
  if (cart.length > MAX_LINE_ITEMS) return bad(res, 'That is more items than we can take in one online order. Please call us.');

  for (const line of cart) {
    if (!line || typeof line.itemId !== 'string' || line.itemId.length < 4) {
      return bad(res, 'That menu is not connected to our register yet, so it cannot take an order.');
    }
    const qty = Number(line.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QUANTITY) return bad(res, 'Check the quantities on your order.');
  }

  // Checked before the order is built: no point creating a ticket in Clover
  // only to find there is nothing to charge.
  if (payEnabled() && !cardToken.startsWith('clv_')) {
    return bad(res, 'We need a card to place the order.');
  }
  if (payEnabled() && (!agreedCents || agreedCents <= 0)) {
    return bad(res, 'Something went wrong adding up your order. Please reload the page.');
  }

  if (!hasToken()) {
    return res.status(503).json({
      error: 'Online ordering is not connected yet.',
      detail: 'No Clover API token is configured for this deployment.'
    });
  }

  try {
    const mId = merchantId();

    // Read the real menu back from Clover so a tampered cart cannot invent an
    // item, a price, or a modifier.
    const [inventory, orderTypeId, groups] = await Promise.all([
      cloverFetch(`/v3/merchants/${mId}/items?expand=modifierGroups%2Ctags%2Ccategories%2CitemStock&limit=1000`),
      pickupOrderTypeId(mId),
      cloverFetch(`/v3/merchants/${mId}/modifier_groups?expand=modifiers&limit=200`)
    ]);
    // Every modifier the register knows, with the group it belongs to and
    // whether the cafe is actually offering it today.
    const modifiers = new Map();
    const groupRules = new Map();
    for (const g of groups?.elements || []) {
      let offered = 0;
      for (const m of g.modifiers?.elements || []) {
        if (m?.id) modifiers.set(m.id, { name: m.name, price: Number(m.price) || 0, groupId: g.id, available: m.available !== false });
        if (m?.id && m.available !== false) offered += 1;
      }
      groupRules.set(g.id, { name: g.name || '', min: groupMinimum(g), offered });
    }
    const catalog = new Map(
      (inventory?.elements || []).filter(isSellable).map((item) => [item.id, item])
    );

    const lineItems = [];
    const alertLines = [];
    const wanted = new Map();
    let subtotal = 0;

    for (const line of cart) {
      const item = catalog.get(line.itemId);
      if (!item) return bad(res, 'One of the items in your cart is no longer on the menu.');
      if (item.available === false) return bad(res, `${item.name} just sold out.`);
      // Labelled off online. Still sold at the counter, so say that.
      if (isCounterOnly(item)) {
        return bad(res, `${item.name} is counter only today, not available to order online.`);
      }

      const wrongDay = checkSpecialDay(item, day);
      if (wrongDay) return bad(res, wrongDay);

      const modifierIds = Array.isArray(line.modifierIds)
        ? line.modifierIds.filter((id) => typeof id === 'string' && id.length > 3).slice(0, 12)
        : [];

      const refusal = checkModifiers(item, modifierIds, modifiers)
        || checkRequired(item, modifierIds, modifiers, groupRules);
      if (refusal) return bad(res, refusal);

      wanted.set(item.id, (wanted.get(item.id) || 0) + Number(line.quantity));

      for (let n = 0; n < Number(line.quantity); n += 1) {
        lineItems.push({
          item: { id: item.id },
          note: clean(line.note, 120) || undefined,
          // Clover's atomic order refuses a modifier sent as a bare id with
          // "data validation error" (Dec 8, every taco plate failed). Send it
          // the way Clover's own docs do: id and name, plus the amount in
          // cents, all read from the register so nothing is overridden.
          modifications: modifierIds.map((id) => {
            const mod = modifiers.get(id);
            return { modifier: { id, name: mod?.name || '' }, name: mod?.name || '', amount: mod?.price || 0 };
          })
        });
      }
      subtotal += centsToDollars(item.price) * Number(line.quantity);
      alertLines.push({
        name: item.name,
        quantity: Number(line.quantity),
        price: centsToDollars(item.price),
        modifiers: modifierIds.map((id) => modifiers.get(id)?.name).filter(Boolean),
        note: clean(line.note, 120)
      });
    }

    // Checked against the count read a moment ago, before anything is
    // written to Clover or a card is touched.
    const tooMany = checkStock(wanted, catalog);
    if (tooMany) return shortStock(res, tooMany);

    // The counts this order is about to use up, kept so they can be counted
    // down once it is paid.
    const limited = [...wanted]
      .filter(([id]) => stockLeft(catalog.get(id)) !== null)
      .map(([id, qty]) => ({ id, qty, name: catalog.get(id).name, before: Number(catalog.get(id).itemStock.quantity) }));

    const payload = {
      orderCart: {
        // The pickup day leads the ticket. On a pre-order this is the only
        // thing standing between the crew and cooking it a day early.
        title: `${day.isToday ? 'TODAY' : day.dayName.toUpperCase() + ' ' + day.dateLabel} ${pickupAt || ''} ${BULLET} ${customerName}`.replace(/\s+/g, ' ').trim().slice(0, 120),
        ...(orderTypeId ? { orderType: { id: orderTypeId } } : {}),
        note: [
          day.isToday
            ? `PICKUP TODAY ${pickupAt || 'as soon as possible'}`
            : `PRE-ORDER ${BULLET} PICKUP ${day.dayName} ${day.dateLabel} at ${pickupAt || '10:30 AM'}`,
          `${customerName} ${customerPhone}`,
          orderNote
        ].filter(Boolean).join(' | ').slice(0, 500),
        lineItems
      }
    };

    if (!ordersEnabled()) {
      return res.status(200).json({
        dryRun: true,
        message: 'Order validated against the live Clover menu but not sent. Set CLOVER_ORDERS_ENABLED=true to fire real tickets.',
        estimatedSubtotal: Math.round(subtotal * 100) / 100,
        pickupDate: day.date,
        preOrder: !day.isToday,
        lineItemCount: lineItems.length,
        wouldCharge: payEnabled(),
        payload
      });
    }

    const order = await cloverFetch(`/v3/merchants/${mId}/atomic_order/orders`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    const orderId = order?.id || order?.order?.id;
    if (!orderId) throw new CloverError('Clover accepted the order but returned no id', 502);

    // Take the money before the kitchen hears about the order.
    //
    // The total comes from Clover, never from the arithmetic above: the
    // register is what applies tax and any item-level rules, so it is the
    // only thing that knows what this order actually costs. Charging our own
    // subtotal would leave the order short paid and the difference owed at
    // the counter, which is the exact problem card payment is here to fix.
    let payment = null;
    if (payEnabled()) {
      let dueCents = Number(order?.total ?? order?.order?.total);
      if (!Number.isFinite(dueCents) || dueCents <= 0) {
        try {
          const saved = await cloverFetch(`/v3/merchants/${mId}/orders/${orderId}`);
          dueCents = Number(saved?.total);
        } catch {
          dueCents = NaN;
        }
      }

      // Clover's total is what gets charged, but only if it matches the
      // figure on the customer's screen. The page adds Hawaii GE using the
      // rates /api/menu reads from Clover, so the two should agree to the
      // cent. If they ever drift, a tax rate changed or rounding differs,
      // this refuses the order instead of charging somebody more than they
      // were shown, and the log line says by exactly how much. It caught
      // exactly that on Dec 7: a $1.04 quote against a $1.09 register total,
      // before the page showed GE at all.
      if (Number.isFinite(dueCents) && dueCents > 0 && Math.abs(dueCents - agreedCents) > 1) {
        console.error('[pay] register total does not match the quoted total', {
          register: dueCents, quoted: agreedCents
        });
        await voidOrder(mId, orderId);
        return res.status(409).json({
          error: `The register totals this order at $${(dueCents / 100).toFixed(2)}, not the $${(agreedCents / 100).toFixed(2)} we showed you. Your card has not been charged. Please call the cafe at (808) 935-8534 and we will sort it out.`,
          charged: false,
          registerTotal: Math.round(dueCents) / 100
        });
      }

      payment = Number.isFinite(dueCents) && dueCents > 0
        ? await chargeOrder({
            orderId,
            cardToken,
            amountCents: Math.round(dueCents),
            email: customerEmail || undefined,
            clientIp: clientIp(req)
          })
        : { paid: false, message: 'We could not work out the total. Nothing was charged. Please call the cafe at (808) 935-8534.' };

      // A card the issuer refused is settled: nothing was taken. Anything
      // else, a timeout or a reply we could not read, might mean Clover took
      // the money and we never heard. Ask the register before telling the
      // customer their card was not charged, because voiding a paid order
      // and sending them away is how somebody pays for food they never get.
      if (!payment.paid && !payment.declined && !payment.skipped) {
        try {
          const after = await cloverFetch(`/v3/merchants/${mId}/orders/${orderId}`);
          if (after?.paymentState === 'PAID' || after?.state === 'paid') {
            console.warn('[pay] charge reply was lost but the register shows it paid', orderId);
            payment = { paid: true, amountPaid: Math.round(dueCents), recovered: true };
          }
        } catch {
          // Leave payment as it is and fall through to the refusal below.
        }
      }

      if (!payment.paid) {
        // Void it back out. An unpaid order left sitting in the register
        // turns into a ticket somebody cooks by mistake.
        await voidOrder(mId, orderId);
        console.warn('[pay] charge failed 402:', { declined: Boolean(payment.declined), message: payment.message });
        return res.status(402).json({
          error: payment.message,
          declined: Boolean(payment.declined),
          charged: false
        });
      }
    }

    // The order is real now, paid or going to be paid at the counter, so
    // what it used comes off the limited items. Never allowed to fail it.
    await countDownStock(mId, limited);

    // Fire the ticket at the kitchen printer. A printer that is offline must
    // not lose the order: it is already saved in Clover either way.
    let printed = true;
    try {
      await cloverFetch(`/v3/merchants/${mId}/print_event`, {
        method: 'POST',
        body: JSON.stringify({ orderRef: { id: orderId } })
      });
    } catch {
      printed = false;
    }

    // Backup alert. After the order is safe in Clover, never in front of it.
    const alert = await sendOrderAlert(orderAlert({
      orderId, day, pickupAt, customerName, customerPhone,
      note: orderNote, lines: alertLines, subtotal, printed, payment
    }));

    // When the card was charged, Clover emails its own receipt to the
    // address passed with the payment (confirmed with a real order Dec 8).
    // Ours only goes out when Clover did not charge, so nobody gets two.
    const receipt = customerEmail && !payment?.paid
      ? await sendCustomerConfirmation(customerEmail, customerConfirmation({
          day, pickupAt, customerName, payment, subtotal,
          // The customer knows it as the dish, not the register's name for it.
          lines: alertLines.map((l) => ({ ...l, name: parseSpecialName(l.name)?.dish || l.name }))
        }))
      : { sent: false };

    console.log('[order] sent', { orderId, paid: Boolean(payment?.paid), printed });
    return res.status(201).json({
      orderId,
      printed,
      emailed: alert.sent,
      receiptSent: receipt.sent || Boolean(payment?.paid),
      charged: Boolean(payment?.paid),
      paidAmount: payment?.paid ? Math.round(payment.amountPaid) / 100 : null,
      cardBrand: payment?.brand || null,
      cardLast4: payment?.last4 || null,
      estimatedSubtotal: Math.round(subtotal * 100) / 100,
      pickupDate: day.date,
      preOrder: !day.isToday,
      message: printed
        ? payment?.paid ? 'Paid and sent to the kitchen.' : 'Order sent to the kitchen.'
        : 'Order saved to the register, but the kitchen printer did not answer. Please call the cafe to confirm.'
    });
  } catch (err) {
    const status = err instanceof CloverError ? err.status : 500;
    console.error('[order] failed', status, err?.message || err);
    return res.status(status).json({ error: 'We could not send that order. Please call the cafe at (808) 935-8534.' });
  }
}

// Best effort, after the order is safe. Any failure here is logged with a
// [stock] prefix and swallowed: the customer has paid and the kitchen has
// the ticket, so a stock count that did not move is the cafe's to fix, not
// a reason to tell them the order failed.
async function countDownStock(mId, limited) {
  for (const { id, qty, name, before } of limited) {
    try {
      const now = await cloverFetch(`/v3/merchants/${mId}/item_stocks/${id}`);
      const after = Number(now?.quantity);
      const next = stockToWrite(before, after, qty);
      if (next === null) {
        console.log('[stock] Clover already counted it', { item: name, before, after, qty });
        continue;
      }
      await cloverFetch(`/v3/merchants/${mId}/item_stocks/${id}`, {
        method: 'POST',
        body: JSON.stringify({ item: { id }, quantity: next })
      });
      console.log('[stock] counted down', { item: name, from: after, to: next });
    } catch (err) {
      console.error('[stock] could not count down', name, err?.message || err);
    }
  }
}

// Best effort. If Clover will not let go of the order we still have to tell
// the customer their card was refused, so a failure here is logged and
// swallowed rather than raised.
async function voidOrder(mId, orderId) {
  try {
    await cloverFetch(`/v3/merchants/${mId}/orders/${orderId}`, { method: 'DELETE' });
    return true;
  } catch {
    console.error('[order] could not void unpaid order', orderId);
    return false;
  }
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}
