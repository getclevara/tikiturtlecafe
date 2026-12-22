// The pickup calendar, shared by /api/menu (to draw the board) and
// /api/order (to check that a requested pickup day is one the cafe offers).
//
// This file no longer knows what is cooking. The dish, the price and whether
// it can still be made all come from Clover, because that is the one place
// the cafe already keeps them up to date. All this does is lay out the days
// and carry the few things Clover has no field for: a photo of the dish and
// the service hours.
//
// Everything is computed on Hawaii time. Vercel runs in UTC, ten hours ahead
// of Hilo, so a naive new Date() would flip to tomorrow's plate at 2 PM
// local, right in the middle of service.

import { readFile } from 'node:fs/promises';

// The cafe takes pickup orders up to a week out, the same window set in
// Clover's own online ordering settings.
const ORDER_HORIZON_DAYS = 7;

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];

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

// Today's date in Hilo as "2026-12-22", the key data/specials.json uses.
export const hiloDateKey = (now = new Date()) => isoDate(hiloToday(now));

// Midnight in Hilo as epoch milliseconds, which is how Clover stamps an
// order's createdTime. Hawaii keeps no daylight saving, so its midnight is
// always 10:00 UTC on the same date.
export function hiloMidnightMs(now = new Date()) {
  const d = hiloToday(now);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 10, 0, 0);
}

// Dish names get looked up across two systems that will never agree on
// spacing or punctuation, so compare them stripped down to letters.
export const dishKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

export async function specialsMeta() {
  const url = new URL('../data/specials.json', import.meta.url);
  const data = JSON.parse(await readFile(url, 'utf8'));
  const photos = {};
  const notes = {};
  for (const [name, entry] of Object.entries(data.dishes || {})) {
    if (entry && entry.image) photos[dishKey(name)] = entry.image;
    if (entry && entry.note) notes[dishKey(name)] = entry.note;
  }
  return {
    cardFeeRate: data.cardFeeRate || 0,
    fallbackImage: data.fallbackImage || '',
    doleWhip: data.doleWhip || '',
    servedFrom: data.servedFrom || '',
    servedTo: data.servedTo || '',
    // Weekdays the cafe is shut for a holiday, keyed by date: "2026-12-25":
    // "Christmas". They drop off the board and the order form entirely, so
    // nobody can book a pickup the kitchen will not be there for.
    closedDates: data.closedDates && typeof data.closedDates === 'object' ? data.closedDates : {},
    // How many of an item the cafe made for a given day, keyed by date and
    // then Clover item id: "2026-12-22": { "XXGJPGAS41NCG": 40 }. Only
    // today's entry is ever read. See _stock.js.
    dailyLimits: data.dailyLimits && typeof data.dailyLimits === 'object' ? data.dailyLimits : {},
    photos,
    notes
  };
}

function mondayOf(d) {
  const dow = d.getDay();
  const m = new Date(d);
  m.setDate(m.getDate() + (dow === 0 ? 1 : dow === 6 ? 2 : 1 - dow));
  return m;
}

// Every weekday the cafe is open, from today out to the order horizon. No
// dish attached yet: /api/menu fills that in from Clover.
export function calendarDays(now = new Date(), closedDates = {}) {
  const today = hiloToday(now);
  const thisMonday = isoDate(mondayOf(today));
  const days = [];
  for (let i = 0; i <= ORDER_HORIZON_DAYS; i += 1) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const dow = d.getDay();
    if (dow === 0 || dow === 6) continue; // the cafe is closed weekends
    if (closedDates[isoDate(d)]) continue; // closed for a holiday
    days.push({
      date: isoDate(d),
      weekday: dow,
      dayName: DAY_NAMES[dow],
      dateLabel: `${MONTHS[d.getMonth()]} ${d.getDate()}`,
      isToday: i === 0,
      daysOut: i,
      // A Clover item says "Tuesday", not which Tuesday. The board it is
      // posted on is this week's, so next week stays blank until the cafe
      // puts it up. Promising a repeat of this week would be a guess.
      thisWeek: isoDate(mondayOf(d)) === thisMonday
    });
  }
  return days;
}

// Used by /api/order, which only needs to know the day is real and open.
export async function specialsPlan(now = new Date()) {
  const meta = await specialsMeta();
  return { ...meta, horizonDays: ORDER_HORIZON_DAYS, days: calendarDays(now, meta.closedDates) };
}

// Holiday closures that fall inside the order window, for the page to name.
export function upcomingClosures(now = new Date(), closedDates = {}) {
  const today = hiloToday(now);
  const out = [];
  for (let i = 0; i <= ORDER_HORIZON_DAYS; i += 1) {
    const d = new Date(today);
    d.setDate(d.getDate() + i);
    const label = closedDates[isoDate(d)];
    if (label) {
      out.push({
        date: isoDate(d),
        dayName: DAY_NAMES[d.getDay()],
        dateLabel: `${MONTHS[d.getMonth()]} ${d.getDate()}`,
        label: String(label)
      });
    }
  }
  return out;
}
