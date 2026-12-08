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

Done, Dec 7 2026:

1. **Clover API token created.** Named `tikiturtlehi website ordering`, Rest
   API. Permissions, verified against the server after a reload: Inventory
   read and write, Merchant read, Orders read and write. Nothing on Customers,
   Employees or Payments.
   Note: the Clover UI shows every box ticked straight after a save. That is
   optimistic local state, not what was stored. Reload the page before
   believing it.
2. **Vercel env set** on `tikiturtlecafe`, all three environments:
   `CLOVER_MERCHANT_ID`, `CLOVER_ENV=production`, `CLOVER_ORDERS_ENABLED=false`,
   and `CLOVER_API_TOKEN` as a secret.
3. **Verified on the preview** at
   `tikiturtlecafe-git-clover-ordering-clevara.vercel.app/order`:
   47 live items, 39 modifier groups, all with real Clover ids. A dry-run order
   resolved the merchant's order type, read prices back from Clover, and built
   the ticket without sending it.

Left to do:

4. Set `CLOVER_ORDERS_ENABLED=true`, redeploy, place one real test order and
   confirm it prints on the Mini 3 and lands in the Orders app. **This is the
   switch that starts printing real tickets.**
5. Merge to `main`, then point the site's Order Online buttons at `/order`
   instead of `clover.com/online-ordering/the-tiki-turtle-cafe-hilo`. Four
   links in `index.html` (nav, hero, menu CTA, mobile dock) and one in
   `llms.txt`. The live link will be `https://tikiturtlehi.com/order`.
6. Drop the Order Pickup page's `noindex` once it is the real front door.

## Where the menu comes from

Clover publishes no REST endpoint for the curated online menu, the one
configured under Ordering tools > Online ordering > Online menus. The docs
have no `menus` resource, and the merchant has no tags set, so there is
nothing to read it from directly.

It does not matter, because the cafe already encodes the whole thing in two
item flags that the Platform API does expose:

| Flag | Meaning |
| --- | --- |
| `hidden: false` | this is on the board right now |
| `available: true` | the kitchen can still make it |

That is the entire rule. On Dec 7 the register held **227 items**. Reading
nothing but those two flags, the price and the category collapses it to the
same handful the hosted ordering page shows:

- 140 are hidden, almost all of them retired daily specials. The "Daily
  Special" category alone holds 101 rows, every plate the cafe has ever run.
- The categories that never reach the website are the ones that are not
  walk-up food: `Tiki Turtle Cafe` (catering platters, hats, shirts),
  `Mauna Loa` and `Lunch Pack` (contract accounts), `Laundry`,
  `Print Options`, and the uncategorised pile (Delivery, WCK Meals, three
  spelling variants of spaghetti). None of these are in `CATEGORY_MAP`, so
  none of them appear.

### Binding a dish to a day

The week's plates carry the weekday in the Clover item name:

```
Monday Special - Corn Chowder Bowl
Tuesday Special - Street Taco's Plate
Wednesday Special - Shoyu  Chicken
```

`parseSpecialName` in `api/menu.js` reads the weekday off the front. It
tolerates the spellings the register actually contains, including "Speical"
and a missing "Special". A row with no weekday, like
`Kalua Pork & Cabbage Bowl`, is not a day's plate: it rides alongside every
posted day as an anytime bowl.

A Clover item names a weekday, not a date, so a posted plate speaks only for
the week it went up on. Next week reads "not posted yet" rather than
promising a repeat of this one.

### Taking one dish off the website but not off the counter

Clover's two switches both move the register and the website together.
"In stock" off marks a dish sold out everywhere, including on the register.
"Show on POS" off takes it off the register too. Neither of them says
"we are still selling this at the counter, we just do not want it ordered
online", which the cafe needs on any day the kitchen has a set number of
portions and wants them to go to walk-ins.

The item screen has no online on/off either. Checked on Dec 7 against the
real item: the only per-item online fields Clover offers are the online name
and the online description.

So that state rides on a **Clover category**. Categories are grouping and
reporting only, so selling is untouched by them.

1. Clover dashboard > Items > Categories > Add category, named
   **Not Online**. One time only.
2. On the dish: Items > Item list > the item > Categories > Assign
   categories > tick **Not Online** > Save. The item keeps Daily Special as
   well, so the register is unchanged.
3. Untick it to put the dish back on the website.

`isCounterOnly` in `api/_clover.js` reads it, and accepts a few spellings of
the same intent (`Not Online`, `No Online`, `Counter Only`, `In Store Only`,
`Hide Online`, `Online Off`), case and spacing ignored. A marked item is
dropped from the browsable menu, dropped from the anytime bowls, and refused
by `api/order.js` even if a tampered cart asks for it by id. The day's plate
is the one place it is still named, because a customer standing on the page
should be told the cafe has it and where to get it.

Clover labels are read the same way, for anyone who reaches for those first,
but a label is the wrong tool here: on the item screen labels sit under
"Order printing" and decide which printer a ticket goes to, so putting one on
an item can send its kitchen ticket somewhere unintended.

### The four states a day can be in

| Status | What the page shows |
| --- | --- |
| `open` | the plate, the price, an add button |
| `soldout` | the plate and the reason, no add button |
| `instore` | the plate, the cash price, "counter only", no add button |
| `unposted` | "Plate not posted yet", no price, the rest of the menu still orderable for that day |

Sold out is shown rather than hidden, because the customer needs to be told
the kitchen cannot make it today. Everywhere else an unavailable item is a
retired row, not a lunch that ran out, so those are dropped, the same as
Clover's own page does.

### What is left in data/specials.json

Only what Clover has no field for: a photo per dish, an optional one-line
note, the service hours and the card fee rate. The dish names, the prices and
the sold out state are not duplicated there any more, so there is no second
place to keep in step.

### Checking it

`GET /api/menu?audit=1` returns a read-only dump of every inventory row with
its `hidden`, `available`, stock, categories and labels. That is how the rule above
was established, and it is how to re-check it if the online page and the
website ever disagree.

## Order alerts

Clover does not email the cafe for an order created through the API. The
mails the owner used to get came from Clover's own hosted storefront, which
this page does not go through. Confirmed on Dec 7: a real test order
(`MFCQGDK7QTJS2`) reached the register and printed, and no mail arrived.

So the kitchen printer was the only alert, and a printer that is asleep or
out of paper loses an order quietly. `api/_notify.js` is the backup: on every
order it mails the cafe the same thing the ticket says, with the pickup day
first, and it names the case where Clover took the order but the printer did
not answer.

It is inert until three variables are set, so a deployment without them
behaves exactly as before:

| Variable | What it is |
| --- | --- |
| `RESEND_API_KEY` | key from resend.com |
| `ORDER_ALERT_FROM` | sender, on a domain verified with the provider |
| `ORDER_ALERT_TO` | one address, or several separated by commas |

Sending needs DNS: `tikiturtlehi.com` is on GoDaddy (`ns43/ns44.domaincontrol.com`)
and carries no MX, so the provider's SPF, DKIM and return-path records have
to be added there. That matters more than usual here because the cafe's own
mail is `hiloarc.org`, behind Proofpoint, which is strict about unaligned
senders. An alert that lands in quarantine is not an alert.

The send never blocks an order: it runs after Clover has accepted it, it
never throws, and `emailed` in the response says whether it went.

## Taking the card online

The first version was order ahead, pay at pickup. That puts a step on the
crew for every single ticket: somebody has to ring up each online order at
the counter, every day, or the cafe cooked for free. That step gets missed.
So the card is charged when the order is placed.

**No card number touches this site.** Clover's hosted iframe collects the
card on Clover's own domain and hands the browser a single-use `clv_` token.
That token is the only thing the page sends us, and the only thing we send
on. The site stays out of PCI scope exactly as it did when it took no money
at all.

### The order of operations matters

1. The browser tokenizes the card. A card Clover will not even tokenize
   never creates an order.
2. `/api/order` validates the cart against the live Clover menu as before.
3. The order is created in Clover.
4. **The register's own total is read back** and compared to the figure the
   customer saw on screen.
5. The card is charged for that total.
6. Only then does the kitchen ticket print.

Step 6 is the whole point of the ordering: the kitchen must never see a
ticket nobody paid for. If the card fails at step 5, the order is voided
back out of Clover and the customer is told. If Clover will not let go of
the order, that is logged and the customer is still told the truth, which is
that nothing was charged.

### Why the total is read back from Clover

The code never charges its own arithmetic. The register is what applies tax
and any item-level rule, so it is the only thing that knows what an order
actually costs. Charging our own subtotal would leave the order short paid
and the difference owed at the counter, which is the exact problem this is
here to fix.

The page also sends `agreedTotal`, the figure it displayed. If Clover's
total differs by more than a cent the order is voided and refused with a
409 rather than charged. These should always match: the cafe's prices
already carry the 4% card fee and the register is not adding tax on top. If
that ever stops being true this catches it on the first order instead of
quietly overcharging somebody, and the log line says by exactly how much.

### Switching it on

Inert until all three are set, so a deployment without them behaves exactly
as before and the site stays on pay at pickup:

| Variable | What it is |
| --- | --- |
| `CLOVER_ECOMM_PUBLIC_KEY` | the PAKMS public key. Public by design, and the only Clover value the browser ever sees |
| `CLOVER_ECOMM_PRIVATE_TOKEN` | charges the token server side. Never leaves the server |
| `CLOVER_PAY_ENABLED` | must be exactly `true`. Anything else fails closed |

Both tokens come from Clover Dashboard > Account & Setup > **Ecommerce API
tokens**, created with integration type **Iframe**. Clover allows one active
ecommerce token pair per merchant, so generating a new one invalidates the
old.

Turning `CLOVER_PAY_ENABLED` off puts the cafe back on pay at pickup with no
code change. Vercel only reads a changed variable on the next deployment, so
redeploy after flipping it.

### Two things the Clover docs do not settle

Both are handled defensively rather than guessed at:

- The docs name the sandbox host for the pay endpoint but never the
  production one, so the ecommerce host is overridable with
  `CLOVER_ECOMM_HOST` if `scl.clover.com` turns out to be wrong.
- The docs disagree on whether this endpoint's bearer token is the Ecommerce
  private token or the platform API token. A 401 means nothing was charged,
  so the call retries once with the other token and logs which one worked.

### Verified with real money, Dec 7 and 8

- First paid test was refused by the total check: the page quoted $1.04,
  the register totaled $1.09. Clover adds 4.7% Hawaii GE on top of the item
  price. The page now reads each item's rate from Clover and shows Subtotal,
  GE and Total, so the quote matches the register to the cent.
- Paid tests then went through: charged, shown paid in Clover, one ticket
  printed.
- The ecommerce private token authenticated on its own; the platform-token
  fallback was never needed.
- Clover emailed its own receipt to the address passed with the payment.
  Email is therefore required on every order, and our own receipt only goes
  out when Clover did not charge the card, so nobody gets two.

## Known gaps

- `index.html` still holds its own hardcoded copy of the weekly specials.
  Now that `/api/menu` reads the board straight from Clover, the home page
  could read the same endpoint and stop being a second place to edit. That is
  a separate change against `main`, deliberately not bundled here.
- The ordering page is `noindex` while it is in preview.
- No dish photos exist yet. Every plate falls back to the cafe mural shot,
  and the alt text is left empty so the fallback is never labelled as food it
  is not. Drop files into `assets/dishes/` and key them in
  `data/specials.json`.

## What the live inventory turned up

Found on Dec 7 against the real register. These are Clover fixes, not code
fixes:

- **Tuesday's taco plate was marked sold out.** "Tuesday Special - Street
  Taco's Plate" was `hidden: false` (correctly on the board) but
  `available: false`, a stale out-of-stock left over from a previous day.
  Fixed on Dec 7 by turning In stock back on, verified against Clover's own
  API rather than the dashboard's optimistic UI. The website followed within
  five minutes.
- **Loco Moco is not on the board.** Both "Monday Special - Loco Moco Plate"
  and its bowl are hidden and unavailable, which is correct if it is not
  running. Nothing is broken; the day simply reads "not posted yet" until a
  plate is unhidden for it.
- **Clover holds several rows per dish**, for example a Shoyu Chicken Bowl at
  $8.32 beside a Shoyu Chicken plate at $14.56. Both are now offered, the
  larger as the headline plate and the smaller as a size beside it, instead
  of one of them being guessed at and dropped.
- **Duplicate and typo rows exist in inventory** (three `spaghetti` rows, a
  `lettuce` beside a `1lb. Lettuce`, `Bread Puddibg`). None reach the website
  because they are uncategorised, but they are worth tidying in Clover.
