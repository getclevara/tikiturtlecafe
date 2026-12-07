// Shared by /api/menu (to draw the calendar) and /api/order (to check that a
// requested pickup day is really one the cafe offers).
//
// Everything here is computed on Hawaii time. Vercel runs in UTC, ten hours
// ahead of Hilo, so a naive new Date() would flip to tomorrow's plate at 2 PM
// local, right in the middle of service.

import { readFile } from 'node:fs/promises';

// The plate special rotates by weekday, and the cafe takes pickup orders up to
// a week out (the same 7 day window set in Clover's online ordering settings).
// So the page does not get one special, it gets an orderable calendar: every
// weekday from today forward, each with the dish that is actually cooking.
//
// All of this is computed on Hawaii time. Vercel runs in UTC, which is ten
// hours ahead of Hilo, so a naive new Date() would roll the menu over to
// tomorrow's plate at 2 PM local.
const ORDER_HORIZON_DAYS = 7;

export function hiloToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Pacific/Honolulu',
    year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const g = {};
  parts.forEach((x) => { g[x.type] = x.value; });
  // Noon avoids any edge where a date-only value lands on the wrong day.
  return new Date(Number(g.year), Number(g.month) - 1, Number(g.day), 12, 0, 0);
}

const isoDate = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function mondayOf(d) {
  const dow = d.getDay();
  const m = new Date(d);
  m.setDate(m.getDate() + (dow === 0 ? 1 : dow === 6 ? 2 : 1 - dow));
  return m;
}

export async function specialsPlan(now = new Date()) {
  const url = new URL('../data/specials.json', import.meta.url);
  const data = JSON.parse(await readFile(url, 'utf8'));
  const fee = 1 + (data.cardFeeRate || 0);
  const today = hiloToday(now);

  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];

  const days = [];
  for (let i = 0; i <= ORDER_HORIZON_DAYS; i += 1) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const dow = d.getDay();
    if (dow === 0 || dow === 6) continue; // the cafe is closed weekends

    const week = data.weeks[isoDate(mondayOf(d))] || null;
    const entry = (week || data.standing).find((x) => x.day === dow);
    if (!entry) continue;

    days.push({
      date: isoDate(d),
      weekday: dow,
      dayName: dayNames[dow],
      dateLabel: `${months[d.getMonth()]} ${d.getDate()}`,
      name: entry.name,
      note: entry.note || '',
      image: entry.image || '',   // empty means no photo of this dish exists
      cashPrice: entry.price,
      price: Math.round(entry.price * fee * 100) / 100,
      // posted=false means the board for that week is not up yet, so this is
      // the standing plate and the dish can still change. Say so, do not fake it.
      posted: Boolean(week),
      isToday: i === 0,
      daysOut: i
    });
  }

  return {
    fallbackImage: data.fallbackImage || '',
    doleWhip: data.doleWhip,
    servedFrom: data.servedFrom,
    servedTo: data.servedTo,
    horizonDays: ORDER_HORIZON_DAYS,
    days
  };
}

