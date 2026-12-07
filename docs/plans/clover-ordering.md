# Clover-powered ordering on tikiturtlehi.com

Built Dec 7, 2026. Branch `clover-ordering`.

Replaces the Clover-hosted ordering page with our own at `/order`, running on
the cafe's real Clover inventory and firing real tickets at the kitchen printer.

## Why

The Clover-hosted page (`the-tiki-turtle-cafe-hilo.cloveronline.com`) as it
stood on Dec 7:

- Showed "Friday Special - Kalua Nachos" on a Monday.
- Showed three sold-out items (Hurricane Chicken Katsu, Surf N Turf, Hot Dog)
  and two sold-out smoothies as empty grey cards.
- Carried no Tiki Turtle branding beyond a thumbnail logo, no photography, no
  descriptions on most items.
- Said nothing about cash versus card pricing.
- Could not know what day it is, so it could never lead with today's plate.

## What is here

| File | Does |
|---|---|
| `order/index.html` | The ordering experience. One file, vanilla JS, no build. |
| `api/menu.js` | `GET /api/menu`. Live Clover inventory, or the fixture. |
| `api/order.js` | `POST /api/order`. Atomic order plus print event. |
| `api/_clover.js` | Clover hosts, auth, the sellable-item filter. Server only. |
| `api/_specials.js` | The 7-day ordering calendar, computed on Hawaii time. |
| `data/specials.json` | Source of truth for the weekly plate specials. |
| `data/menu-fixture.json` | The published menu, for preview without a token. |
| `assets/dishes/` | Per-dish photos for the hero. |
| `vercel.json`, `package.json` | First serverless config in this repo. |

## How an order reaches the kitchen

Exactly the path Clover's own online ordering uses:

1. `POST /v3/merchants/{mId}/atomic_order/orders` creates the ticket, tagged
   with the merchant's online or pickup order type so it behaves like the
   orders the crew already sees.
2. `POST /v3/merchants/{mId}/print_event` fires it at the firing device's
   order printer. Tiki's is the Mini 3.

If the printer does not answer, the order is still saved in Clover and the
customer is told to call. An order is never silently lost.

## Rules the code enforces

- **Prices and names never come from the browser.** The cart arrives as Clover
  item ids and quantities; every price is read back from Clover before the
  order is built. A tampered cart cannot invent an item or a price.
- **Nothing reaches the live POS unless `CLOVER_ORDERS_ENABLED=true`.** Any
  other value, including missing, runs the endpoint in dry-run: it validates
  against the live menu and returns the payload it would have sent. Deploying
  this code cannot by itself start printing tickets.
- **The pickup day is validated server side** against the same calendar the
  page draws. A browser can post any date; the server decides.
- **20 minute prep minimum, 10:30 AM earliest pickup, 1:50 PM last pickup.**
  Same-day slots start at `max(10:30, now + 20min)` rounded up to ten minutes.
- **Hawaii time, always.** Vercel runs in UTC, ten hours ahead of Hilo. Both
  the server calendar and the page clock use `Pacific/Honolulu` explicitly, or
  the menu would roll to tomorrow's plate at 2 PM local, mid-service.
- **Never show a photo of the wrong dish.** A day with no photo of its own
  falls back to a neutral cafe shot.

## Pre-ordering

The page offers every weekday from today through seven days out, matching the
"7 days in advance" already set in Clover's online ordering settings. Each day
shows the plate that is actually cooking, pulled from `data/specials.json`.

Days in a week whose board is not posted yet fall back to the standing menu and
are labelled "usual plate", so a customer is never promised a dish we have not
committed to.

A pre-order ticket leads with the pickup day in the order title, in caps, so it
cannot be mistaken for a today order at the printer.

## Open decisions

1. **Cash versus card.** Clover inventory prices include the 4% card fee
   ($14.56, $15.08, $15.60). The page shows that price with the cash price
   underneath. Whether a customer paying cash at pickup gets 4% off at the
   register is a cafe policy question, not a code question. Decide it, then the
   copy can state it plainly.
2. **Payment timing.** v1 is order ahead, pay at pickup, which keeps the site
   entirely out of PCI scope. Taking card online means the Clover ecommerce
   iframe (tokenized card, no raw card data on our server) plus an ecommerce
   API token. That is a second phase, not a blocker.
3. **Pre-order ticket timing.** Pre-orders currently print immediately with the
   pickup day in the title. The alternative is to hold them and print on the
   day, which needs a scheduled job. Printing now means the crew physically
   sees every order; decide which the kitchen prefers.

## Go live

1. Clover Dashboard > Account & Setup > **API tokens** > Create new token.
   Read-only first, to prove the menu path with no write risk.
2. Set on Vercel: `CLOVER_MERCHANT_ID=J7V41HE8XDP11`, `CLOVER_ENV=production`,
   `CLOVER_API_TOKEN=...`, and leave `CLOVER_ORDERS_ENABLED` unset.
   `/order` then runs on the real inventory and still cannot send an order.
3. Widen the token to allow order writes, set `CLOVER_ORDERS_ENABLED=true`,
   and place one real test order. Confirm it prints on the Mini 3 and appears
   in the Orders app.
4. Point the site's "Order Online" buttons at `/order` instead of
   `clover.com/online-ordering/the-tiki-turtle-cafe-hilo`. Four links in
   `index.html` (nav, hero, menu CTA, mobile dock) and one in `llms.txt`.

## Known gaps

- `index.html` still holds its own hardcoded copy of the weekly specials.
  `data/specials.json` is now the source of truth for `/order` only. Rewiring
  the home page to read it is a separate change, deliberately not bundled here.
- The ordering page is `noindex` while it is in preview.
