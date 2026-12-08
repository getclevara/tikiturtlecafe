// Emails the cafe when an order comes in.
//
// Clover does not notify on orders created through the API: the mails the
// cafe used to get came from Clover's own hosted storefront, which this page
// does not go through. Checked on Dec 7 against a real test order, and
// nothing arrived. So the kitchen printer was the only alert, and a printer
// that is asleep or out of paper loses the order quietly.
//
// This is the backup. It never throws and never blocks an order: a mail
// provider having a bad day must not cost the cafe a sale.

const CAFE_TZ = 'Pacific/Honolulu';

function stamp(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: CAFE_TZ, weekday: 'short', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit'
  }).format(date);
}

export function alertConfigured() {
  return Boolean(process.env.RESEND_API_KEY && process.env.ORDER_ALERT_TO && process.env.ORDER_ALERT_FROM);
}

// Builds the mail the cafe reads at a glance: pickup day first, because that
// is what decides whether this gets cooked now or Friday.
export function orderAlert({ orderId, day, pickupAt, customerName, customerPhone, note, lines, subtotal, printed, payment }) {
  const when = day.isToday
    ? `TODAY ${pickupAt || 'as soon as possible'}`
    : `${day.dayName.toUpperCase()} ${day.dateLabel} at ${pickupAt || '10:30 AM'}`;
  const kind = day.isToday ? 'ORDER' : 'PRE-ORDER';

  const body = [
    `${kind} for pickup ${when}`,
    '',
    `${customerName}   ${customerPhone}`,
    note ? `Note: ${note}` : null,
    '',
    ...lines.map((l) => {
      const mods = l.modifiers.length ? `\n      + ${l.modifiers.join(', ')}` : '';
      const ln = l.note ? `\n      "${l.note}"` : '';
      return `  ${l.quantity} x ${l.name}   $${(l.price * l.quantity).toFixed(2)}${mods}${ln}`;
    }),
    '',
    `  Subtotal (card prices)   $${subtotal.toFixed(2)}`,
    // Whether the money is already in matters more to the crew than any
    // other line here: it decides what happens at the counter on pickup.
    payment?.paid
      ? `  PAID ONLINE   $${(Math.round(payment.amountPaid) / 100).toFixed(2)} on ${[payment.brand, payment.last4 ? `ending ${payment.last4}` : null].filter(Boolean).join(' ') || 'card'}`
      : '  NOT PAID YET. Collect at pickup.',
    '',
    printed ? 'Ticket printed at the cafe.' : 'WARNING: the kitchen printer did not answer. This order is in the register but no ticket came out.',
    '',
    `Clover order ${orderId}`,
    `Placed ${stamp()} Hawaii time, from tikiturtlehi.com/order`
  ].filter((l) => l !== null).join('\n');

  const total = payment?.paid
    ? `$${(Math.round(payment.amountPaid) / 100).toFixed(2)} PAID`
    : `$${subtotal.toFixed(2)}`;
  return {
    subject: `${kind} ${when} ${'·'} ${customerName} ${'·'} ${total}${printed ? '' : ' (NOT PRINTED)'}`,
    body
  };
}

// The customer's copy. Only what they need to show up at the right time
// and know what they paid: no register ids, no printer warnings.
export function customerConfirmation({ day, pickupAt, customerName, lines, payment, subtotal }) {
  const when = day.isToday
    ? `today at ${pickupAt || 'the soonest slot'}`
    : `${day.dayName}, ${day.dateLabel} at ${pickupAt || '10:30 AM'}`;
  const first = String(customerName || '').trim().split(/\s+/)[0] || 'there';
  const paidLine = payment?.paid
    ? `Paid $${(Math.round(payment.amountPaid) / 100).toFixed(2)}${payment.last4 ? ` on the card ending ${payment.last4}` : ''}. Nothing more to pay at pickup.`
    : `Total about $${subtotal.toFixed(2)} plus tax, paid at pickup.`;

  const body = [
    `Aloha ${first},`,
    '',
    `Your order is in. Pick it up ${when}.`,
    '',
    ...lines.map((l) => {
      const mods = l.modifiers.length ? ` (${l.modifiers.join(', ')})` : '';
      return `  ${l.quantity} x ${l.name}${mods}`;
    }),
    '',
    paidLine,
    '',
    'The Tiki Turtle Cafe',
    '1099 Waianuenue Ave, Hilo',
    '(808) 935-8534',
    '',
    'Need to change something? Call us and we will sort it out.'
  ].join('\n');

  return {
    subject: `Your Tiki Turtle order: pickup ${day.isToday ? 'today' : day.dayName + ' ' + day.dateLabel}`,
    body
  };
}

// Same provider and sender as the cafe alert, so it is live the moment that
// is. Never throws and never blocks the order.
export async function sendCustomerConfirmation(to, message) {
  if (!alertConfigured() || !to) return { sent: false, reason: 'not configured' };
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: process.env.ORDER_ALERT_FROM,
        to: [to],
        // Replies go to the cafe, not to an unattended sending address.
        reply_to: process.env.ORDER_ALERT_TO.split(',')[0].trim(),
        subject: message.subject,
        text: message.body
      })
    });
    return res.ok ? { sent: true } : { sent: false, reason: `provider returned ${res.status}` };
  } catch {
    return { sent: false, reason: 'provider unreachable' };
  }
}

export async function sendOrderAlert(alert) {
  if (!alertConfigured()) return { sent: false, reason: 'not configured' };
  try {
    const to = process.env.ORDER_ALERT_TO.split(',').map((s) => s.trim()).filter(Boolean);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: process.env.ORDER_ALERT_FROM,
        to,
        subject: alert.subject,
        text: alert.body
      })
    });
    if (!res.ok) return { sent: false, reason: `provider returned ${res.status}` };
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: 'provider unreachable' };
  }
}
