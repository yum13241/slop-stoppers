# Assets

The code is AGPL-3.0-or-later (see `LICENSE`). Assets are licensed separately, per file.
Every shipped model is listed with its exact source in `public/game/models/CREDITS.json`,
which `npm run assets` regenerates.

| Folder | Source | Author | License |
|---|---|---|---|
| `public/game/models/weapons/1911.glb`, `awm.glb`, `sks.glb` | Animated FPS Guns (Jun 2018) | Quaternius | CC0 1.0 |
| `public/game/models/weapons/akm.glb`, `izh43.glb`, `mp40.glb`, `famas.glb` | Ultimate Gun Pack (Jul 2019) | Quaternius | CC0 1.0 |
| `public/game/models/pickups/` | Blaster Kit 2.1 | Kenney | CC0 1.0 |
| `public/game/models/players/` | Blocky Characters 2.0 | Kenney | CC0 1.0 |
| `public/game/models/sprites/muzzle-flash.png` | Smoke Particles (`PNG/Flash/flash00.png`) | Kenney | CC0 1.0 |

The models aren't byte-for-byte copies: `tools/convert-assets.mjs` converts FBX to glTF, rescales
to meters, points muzzles down -Z, merges material groups, and strips whole-gun root motion from
the 2018 clips. Colors come from the palette in `public/game/modeldef.txt`.

Hit effects are Quake-style particles drawn as low-poly chunks (no art). The behavior is ported from
Quake's `r_part.c` (GPL-2.0-or-later); see `src/client/effects.ts`.

## Updating

1. Put the downloaded zip in `graphics/` (kept out of git; it's the raw download).
2. Add an entry to `tools/asset-manifest.json`.
3. `npm run assets`, then check it on `/?gallery`.

Only add assets whose license is clear (CC0 or CC-BY with the author recorded here).
No AI-generated art, and nothing ripped from other games.
