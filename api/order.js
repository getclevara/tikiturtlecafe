// POST /api/order
//
// Creates a pickup order in the cafe's Clover account and fires it to the
// kitchen printer. No card data touches this function: v1 is order ahead and
// pay at pickup, which keeps the site entirely out of PCI scope.
//
// Two hard rules in here:
//   1. Prices and names are never taken from the browser. The cart arrives as
//      item ids and quantities, and every price is read back from Clover.
//   2. Nothing is written to the live POS unless CLOVER_ORDERS_ENABLED is
//      exactly "true". Otherwise the function returns the payload it would
//      have sent, so the whole flow can be exercised without printing tickets.

import {
  cloverFetch,
  merchantId,
  hasToken,
  ordersEnabled,
  isSellable,
  isCounterOnly,
  centsToDollars,
  CloverError
} from './_clover.js';
import { specialsPlan } from './_specials.js';
import { orderAlert, sendOrderAlert } from './_notify.js';

const BULLET = '\u00b7';
const MAX_LINE_ITEMS = 40;
const MAX_QUANTITY = 20;

function bad(res, message) {
  return res.status(400).json({ error: message });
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
    const list = (types?.elements || []).filter((t) => t && !t.deleted);
    const match =
      list.find((t) => /online/i.test(t.label || '')) ||
      list.find((t) => /pick\s*up|pickup|to.?go|take.?out/i.test(t.label || '')) ||
      list[0];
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

  if (customerName.length < 2) return bad(res, 'We need a name for the order.');
  if (customerPhone.replace(/\D/g, '').length < 10) return bad(res, 'We need a phone number we can text when it is ready.');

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
      cloverFetch(`/v3/merchants/${mId}/items?expand=modifierGroups%2Ctags%2Ccategories&limit=1000`),
      pickupOrderTypeId(mId),
      cloverFetch(`/v3/merchants/${mId}/modifier_groups?expand=modifiers&limit=200`)
    ]);
    // Every modifier the register knows, with the group it belongs to and
    // whether the cafe is actually offering it today.
    const modifiers = new Map();
    for (const g of groups?.elements || []) {
      for (const m of g.modifiers?.elements || []) {
        if (m?.id) modifiers.set(m.id, { name: m.name, groupId: g.id, available: m.available !== false });
      }
    }
    const catalog = new Map(
      (inventory?.elements || []).filter(isSellable).map((item) => [item.id, item])
    );

    const lineItems = [];
    const alertLines = [];
    let subtotal = 0;

    for (const line of cart) {
      const item = catalog.get(line.itemId);
      if (!item) return bad(res, 'One of the items in your cart is no longer on the menu.');
      if (item.available === false) return bad(res, `${item.name} just sold out.`);
      // Labelled off online. Still sold at the counter, so say that.
      if (isCounterOnly(item)) {
        return bad(res, `${item.name} is counter only today, not available to order online.`);
      }

      const modifierIds = Array.isArray(line.modifierIds)
        ? line.modifierIds.filter((id) => typeof id === 'string' && id.length > 3).slice(0, 12)
        : [];

      const refusal = checkModifiers(item, modifierIds, modifiers);
      if (refusal) return bad(res, refusal);

      for (let n = 0; n < Number(line.quantity); n += 1) {
        lineItems.push({
          item: { id: item.id },
          note: clean(line.note, 120) || undefined,
          modifications: modifierIds.map((id) => ({ modifier: { id } }))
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
        payload
      });
    }

    const order = await cloverFetch(`/v3/merchants/${mId}/atomic_order/orders`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    const orderId = order?.id || order?.order?.id;
    if (!orderId) throw new CloverError('Clover accepted the order but returned no id', 502);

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
      note: orderNote, lines: alertLines, subtotal, printed
    }));

    return res.status(201).json({
      orderId,
      printed,
      emailed: alert.sent,
      estimatedSubtotal: Math.round(subtotal * 100) / 100,
      pickupDate: day.date,
      preOrder: !day.isToday,
      message: printed
        ? 'Order sent to the kitchen.'
        : 'Order saved to the register, but the kitchen printer did not answer. Please call the cafe to confirm.'
    });
  } catch (err) {
    const status = err instanceof CloverError ? err.status : 500;
    return res.status(status).json({ error: 'We could not send that order. Please call the cafe at (808) 935-8534.' });
  }
}

function safeParse(text) {
  try { return JSON.parse(text); } catch { return null; }
}
