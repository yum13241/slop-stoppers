# Third-party code and ideas

Slop Stoppers' own code is AGPL-3.0-or-later (see `LICENSE`). Assets are listed in `ASSETS.md`.
This file records code and designs we took from elsewhere, and on what terms.

## ZMovement (UZDoom mod) by Ivory Duke

**Thank you my man Ivory.**

Used for: the movement design. Autojump (hold jump to keep bunnyhopping) and the optional hard cap on
air speed (`Player.MaxHopSpeed`) come from ZMovement; see `src/shared/sim/movement.ts`.

Terms: Ivory Duke gave permission to use ZMovement freely. His statement, as given to us:

> I AM NO LONGER INVOLVED IN DOOM MODDING, YOU MAY USE ZMOVEMENT AS YOU PLEASE, DO WHATEVER YOU
> WANT WITH IT, JUST WRITE SOMEWHERE "THANK YOU MY MAN IVORY" OR SIMILAR.
> PATCHES WILL NEVER BE UPDATED, IF YOU WANT THAT YOU'LL HAVE TO FIGURE IT OUT ON YOUR OWN.
> YOU ARE FREE TO POPULATE THE COMMENTS WITH PATCHES OF YOUR MAKING.

ZMovement's thread: https://forum.zdoom.org/viewtopic.php?t=65095 (add a link to the exact post
here if it's posted publicly).

This is a permissive grant (use freely, with credit), so ZMovement-derived code can be included
under our AGPL. It covers Ivory's code only. ZMovement's sound effects come from DUSK, Painkiller,
Unreal Tournament and Quake Champions, which weren't his to give away, so none of them are used here.

## Quake and QuakeWorld by id Software

GPL-2.0-or-later, which can be combined into an AGPL-3.0-or-later project.

- `src/shared/sim/movement.ts`: player movement follows QuakeWorld's `pmove.c` (`PM_Friction`,
  `PM_Accelerate`, `PM_AirAccelerate`, jumping before friction, the jump "don't pogo" bit), and its
  collision follows `PM_FlyMove`, `PM_GroundMove` and `PM_ClipVelocity`.
- `src/client/effects.ts`: hit particles follow Quake's `R_RunParticleEffect` (`r_part.c`) and
  `SpawnBlood`/`TraceAttack` (`weapons.qc`).

Both were written from the original code's behavior; Quake's palette and other game data are not used.

## Quake III Arena by id Software

GPL-2.0-or-later. Idea, written from its behavior: `Player.AirStepUp` steps up ledges while airborne
and not rising, as `PM_StepSlideMove` does in the air, which is what makes Quake 3-style stair
jumping keep its momentum.

- `src/shared/world/world.ts`: box traces follow `CM_TraceThroughBrush` (`cm_trace.c`).
- `src/shared/world/brush.ts`: brush bevels follow q3map's `AddBrushBevels`.
- `src/shared/sim/movement.ts`: the ground check follows `PM_GroundTrace` (a slope steeper than about
  45 degrees isn't a floor; moving away from the floor is a jump).

## Quake map sources by id Software

GPL (the 2006 release names no version; see `tests/fixtures/quake/release_readme.txt`). Some of the
original `.MAP` files are test data in `tests/fixtures/quake/`; they aren't part of the game.

## Squake (Minecraft mod)

Idea only, no code: the soft and hard speed caps applied on each jump (`Player.HopSoftCap`,
`Player.HopSoftCapKeep`, `Player.HopHardCap`).

## RRWM (UZDoom reloading library)

Idea and naming only, no code: the reloading system in `src/shared/sim/weapons.ts` follows RRWM's
design (a clip separate from the reserve, reload modes, round-by-round reloads that can be
interrupted, dry fire states) and keeps its names (`A_ReloadFullClip`, `A_CheckReloadDone`,
`GetClipAmount()`, `RM_FULLAUTO` and so on), so RRWM-based weapon code reads the same here.

## UZDoom (and GZDoom, which it forked)

GPL-3.0-or-later. Doom movement's air friction uses UZDoom's formula for it, inherited from GZDoom
(`1.0004 - 0.0941 * aircontrol`, none at the default 1/256).

Otherwise idea and naming only: the DECORATE and MODELDEF formats, `A_*` action names and `WRF_*`/`FBF_*`
flag values, so existing knowledge and code carry over.
