Map materials, as TrenchBroom sees them (its Slop Stoppers config uses this folder as the root):
a material named `range/floor` is `range/floor.png` here.

- `special/` is for tool materials, never drawn: `clip` (blocks players, invisible), `sky`,
  `trigger`, `skip`, `hint`.
- `liquid/` is for liquids: drawn see-through, not solid (no swimming or damage yet).
- Everything else is drawn. Until the renderer uses textures, each material gets a flat color.

Images go here from CC0 packs through the asset tools, like the models, and get listed in ASSETS.md.
