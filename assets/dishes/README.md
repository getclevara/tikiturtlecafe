# Dish photos

One photo per plate special, used as the hero image on /order.

Rules:
- The photo must be of that exact dish. A photo of a different plate is worse
  than no photo: the ordering page falls back to a neutral cafe shot when the
  `image` field in `data/specials.json` is empty, and it drops the dish name
  out of the alt text so the fallback is never labelled as food it is not.
- Landscape or square crops work best. The hero crops to a wide box on desktop
  and a shorter one on mobile, centred around 60% down the frame.
- Name the file after the dish, lowercase and hyphenated, for example
  `corn-chowder-bowl.jpg`.

To wire one up, drop the file here and add the dish to the `dishes` block in
`data/specials.json`, keyed by the Clover item name with the weekday prefix
stripped off:

```json
"Corn Chowder Bowl": { "image": "/assets/dishes/corn-chowder-bowl.jpg", "note": "" }
```

The key is matched ignoring case, spaces and punctuation, so the Clover row
`Monday Special - Corn Chowder Bowl` finds it. Nothing else in that file
needs touching: the dish, the price and whether it is sold out all come from
Clover.
