Map materials, as TrenchBroom sees them (its Slop Stoppers config uses this folder as the root):
a material named `range/floor` is `range/floor.png` here.

- `special/` is for tool materials, never drawn: `clip` (blocks players, invisible), `sky`,
  `trigger`, `skip`, `hint`.
- `liquid/` is for liquids: drawn see-through, not solid (no swimming or damage yet).
- Everything else is drawn. Until the renderer uses textures, each material gets a flat color.

- `prototype/<color>/texture_NN` are Kenney's Prototype Textures, for building.
- `range/` are the firing range's three materials.

The images come from CC0 packs in `graphics/` through `npm run assets:textures` (see
`tools/asset-manifest.json`), shrunk to 128 px: at TrenchBroom's default scale a pixel is a map unit,
so a texture covers 4 m. Each is listed in `CREDITS.json` here and in ASSETS.md.
