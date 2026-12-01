# Assets

The code is AGPL-3.0-or-later (see `LICENSE`). Assets are licensed separately, per file.
Every shipped model, texture and sound is listed with its exact source in
`public/game/models/CREDITS.json`, `public/game/textures/CREDITS.json` and
`public/game/sounds/CREDITS.json`, which `npm run assets` regenerates.

| Folder | Source | Author | License |
|---|---|---|---|
| `public/game/models/weapons/1911.glb`, `awm.glb`, `sks.glb` | Animated FPS Guns (Jun 2018) | Quaternius | CC0 1.0 |
| `public/game/models/weapons/akm.glb`, `izh43.glb`, `mp40.glb`, `famas.glb` | Ultimate Gun Pack (Jul 2019) | Quaternius | CC0 1.0 |
| `public/game/models/pickups/` | Blaster Kit 2.1 | Kenney | CC0 1.0 |
| `public/game/models/players/` | Blocky Characters 2.0 | Kenney | CC0 1.0 |
| `public/game/models/sprites/muzzle-flash.png` | Smoke Particles (`PNG/Flash/flash00.png`) | Kenney | CC0 1.0 |
| `public/game/textures/` (all of it) | Prototype Textures 1.0 | Kenney | CC0 1.0 |

The models aren't byte-for-byte copies: `tools/convert-assets.mjs` converts FBX to glTF, rescales
to meters, points muzzles down -Z, merges material groups, and strips whole-gun root motion from
the 2018 clips. Colors come from the palette in `public/game/modeldef.txt`.

Hit effects are Quake-style particles drawn as low-poly chunks (no art). The behavior is ported from
Quake's `r_part.c` (GPL-2.0-or-later); see `src/client/effects.ts`.

## Sounds

All CC0. Each gun sound is a cut from a longer recording (the times are in the credits file).

| File(s) | Source | Author |
|---|---|---|
| `weapons/1911-fire.mp3` | [Darkscape 1911 A1](https://freesound.org/s/395789/) | nioczkus |
| `weapons/akm-fire.mp3`, `famas-fire.mp3` | [An AK-47 being shot](https://freesound.org/s/855842/) ([plain version](https://freesound.org/s/855841/)) | serøutōnin//deprivəd |
| `weapons/izh43-fire.mp3` | [A SPAS 12 shotgun being shot once](https://freesound.org/s/882375/) | serøutōnin//deprivəd |
| `weapons/izh43-open/load1/load2/close.mp3` | [A SPAS 12 shotgun being loaded with 3 shells and cocked](https://freesound.org/s/882671/) | serøutōnin//deprivəd |
| `weapons/mp40-fire.mp3` | [smgshoot2](https://freesound.org/s/249779/) | tehlordoswag420 |
| `weapons/sks-fire.mp3`, `awm-bolt.mp3` | [A rifle gun shot](https://freesound.org/s/686074/) | 1234Thekrebwgus |
| `weapons/awm-fire1.mp3`, `awm-fire2.mp3` | [FPS Sniper Shot](https://freesound.org/s/816114/), [Alt](https://freesound.org/s/816113/) | qubodup |
| `weapons/dryfire.mp3` | [Daisy Powerline 880 dry fired](https://freesound.org/s/740316/) | FOSSarts |
| `impacts/` | Impact Sounds | Kenney |

CC0 asks for nothing, but credit is the polite thing, and serøutōnin//deprivəd asks for it.

## Updating

1. Put the download in `graphics/` or `sounds/` (both kept out of git; they're the raw downloads).
2. Add an entry to `tools/asset-manifest.json`. For a sound, that's its pack under `soundPacks`
   (with the Freesound URL and author) and a cut under `sounds`.
3. `npm run assets` (or `npm run assets:sounds` for just the sounds), then check models on
   `/?gallery` and sounds in the range. Sounds also need a line in `public/game/sndinfo.txt`.

Only add assets whose license is clear (CC0 or CC-BY with the author recorded here).
No AI-generated art or sound, and nothing ripped from other games. For sounds, that also rules out
libraries with "royalty-free" terms that forbid redistributing the files themselves.
