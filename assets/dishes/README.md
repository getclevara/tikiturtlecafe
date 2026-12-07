# Dish photos

One photo per plate special, used as the hero image on /order.

Rules:
- The photo must be of that exact dish. A photo of a different plate is worse
  than no photo: the ordering page falls back to a neutral cafe shot when the
  `image` field in `data/specials.json` is empty.
- Landscape or square crops work best. The hero crops to a wide box on desktop
  and a shorter one on mobile, centred around 60% down the frame.
- Name the file after the dish, lowercase and hyphenated, for example
  `corn-chowder-bowl.jpg`.

To wire one up, drop the file here and set the matching day's `image` in
`data/specials.json`, for example `"image": "/assets/dishes/corn-chowder-bowl.jpg"`.
