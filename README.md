# Slop Stoppers

A browser arena shooter in the Doom/Quake mold: hitscan, low spread, fast weapon switching,
endless free-for-all. Weapons are defined in a DECORATE dialect and mapped to models with a
MODELDEF dialect, so balancing means editing text files, not code.

## Running it

```sh
npm install
npm run assets   # converts the packs in graphics/ into public/game/models (already done once)
npm run dev      # http://localhost:5173
```

- `/` is the firing range: click to look, WASD, Space jump, **M cycles movement styles**, LMB fire,
  RMB alt-fire (or zoom), Z zoom, 1-7 or the wheel to switch weapons, H hand, B blood color,
  **R reloads the weapon files and models** after you edit them.
- `/?gallery` shows every converted model side by side, for checking new assets.
- `?scale=0.5` renders at half resolution (for the weak laptops).
- `?blood=purple` (or B in the range) turns blood purple, for events where red is too much.

```sh
npm test           # parsers + weapon sim
npm run typecheck
npm run build      # -> dist/
npm run worker:dev # build, then Worker + room Durable Object locally (serves dist/)
```

`wrangler dev` serves the last build in `dist/`, not your source, so use `npm run worker:dev`
(or keep `npm run worker:watch` running next to `npx wrangler dev`). It also needs workerd's install script, which npm held back: run
`npm install-scripts approve workerd` (or `npm rebuild workerd`) once.

## Layout

| Path | What |
|---|---|
| `public/game/decorate.txt` | Root DECORATE file; `#include`s the rest of `public/game/decorate/` |
| `public/game/modeldef.txt` | Sprite+frame to model+clip mapping, plus the shared color palette |
| `src/shared/defs/` | Tokenizer, DECORATE parser/compiler, MODELDEF parser |
| `src/shared/sim/weapons.ts` | The weapon state machine (runs on client and, later, the server) |
| `src/shared/sim/movement.ts` | Player movement and box collision (Quake or Doom style, from DECORATE) |
| `src/client/` | Range, gallery, viewmodel, model loading |
| `src/server/worker.ts` | Worker + `Room` Durable Object (currently just relays messages) |
| `tools/` | Asset converter (FBX to glTF) and its manifest |

## DECORATE dialect

It reads like GZDoom's DECORATE, with these differences:

- Sprite names can be any length, or all digits: `AWMBolt BCD 3`, `1911 A 1`. `#### #` works with or
  without quotes.
- Class headers can start with the kind: `Weapon SS_AWM : SS_Weapon`, `Ammo Shells`. `Actor` works too.
- Tics run at 35 per second, like Doom.
- `A_FireBullets(h, v, count, damage)`: the damage is exactly what you write. Add
  `FBF_DOOMDAMAGE` to the flags for Doom's ×1d3 roll. The first-shot rule is GZDoom's: one bullet
  with `refire == 0` is exact, and `-1` bullets always gets spread.
- Default `A_Raise`/`A_Lower` speed is 12 (Slick'n Smooth's default), not 6.
- `A_WeaponReady(WRF_NOFIRE)` opens a switch window that stays open until the weapon reaches a
  full `A_WeaponReady` again.
- New: chambers. `Weapon.Chambers N` is how many rounds sit in the gun (2 for a double-barrel).
  `A_Unchamber(n)`/`A_Chamber(n)` empty or fill them for free (a bolt cycling), `A_Load(n)` fills
  them from the ammo pool (shells into barrels), `A_JumpIfUnchambered("Label")` (all empty),
  `A_JumpIfChambered(n, "Label")` (at least n loaded), `A_JumpIfNoAmmo("Label")`. Loaded rounds
  survive being holstered, so you can't skip a bolt cycle or a reload by switching away and back.
- `refire` only counts up for weapons that fire single bullets (it's only used for "first shot is
  exact"), and stops at 255.
- New: `A_ZoomToggle`, `Weapon.ZoomFactor`, `Weapon.ZoomSpread` (spread multiplier while zoomed).
- New: `A_WeaponRotate(pitch, yaw, roll)` for 3D viewmodels, alongside `A_WeaponOffset`.
- New: `A_SetSprite("Name")` swaps the sprite and keeps the frame.
- Bullets stop at Doom's `MISSILERANGE`, 2048 units (64 m). `Weapon.Range` changes it per weapon;
  `A_FireBullets`' 7th argument changes it per shot, like GZDoom.
- New: `Weapon.Falloff near, far, fraction` (meters): full damage up to `near`, blending to
  `fraction` × damage at `far`. A fraction over 1 is reverse falloff (the AWM's damage climbs).
- Right-click runs `AltFire`; on weapons without one it runs `Zoom` (with `WRF_ALLOWZOOM`).
- From ZScript: trailing `;`, `Default { }`, `States(Weapon)`, and `{ A_One(); A_Two(); }` blocks
  (plain calls only).
- GZDoom actions we haven't implemented load as warnings, not errors.

## Movement

Player classes in `public/game/decorate/player.txt` (anything inheriting `PlayerPawn`) set the
movement with `Player.*` properties, in Quake units (32 per meter) per second:

| Class | Style |
|---|---|
| `SS_Player` (default) | **HybridMove**: QuakeWorld, plus hold-to-bunnyhop, Quake 3-style stair jumping, and Squake-style speed caps |
| `SS_PlayerQW` | Plain QuakeWorld: no autojump (jumps buffer like QW's), no caps, no air step-up |
| `SS_PlayerDoom` | Doom: `Player.Thrust` plus `Player.DoomFriction` per tic, GZDoom's `sv_aircontrol 0.25` |

These classes are presets; every `Player.*` number is meant to become a slider in the host menu.

The Quake path follows QuakeWorld's `pmove.c` (GPL). Credits and terms for everything we took from
elsewhere (Quake, ZMovement, Squake) are in `THIRD_PARTY.md`. Thank you my man Ivory.

## MODELDEF dialect

```
Material "Wood" Color "B5703A"          // global palette, applied by material name

Model SS_AWM                            // class name; several blocks per class are fine
{
	Path "models/weapons"
	Model 0 "awm.glb"
	Scale 0.5 0.5 0.5
	Offset 0 -0.12 -0.44                // meters: right, up, toward camera (held to the side)
	CenterOffset 0 -0.17 -0.42          // used instead when the gun is centered
	Frame AWM A 0 ""                    // "" = rest pose
	Frame AWMFire AB 0 "FireWOBullet" 0 Speed 1.1
	Frame AWMScope A -1                 // -1 = no model
}
```

A clip keeps playing across consecutive frames that name it; otherwise it starts at the given
tic (default 0). The model files' own clips only move parts (bolt handle, slide, shells); whole-gun
motion is DECORATE's job via `A_WeaponOffset`/`A_WeaponRotate`.
