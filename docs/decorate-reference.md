# DECORATE reference

Everything in DECORATE that this engine does something with. It's written by `npm run reference`
from the code (`src/shared/sim/weapons.ts` and `src/shared/defs/reference.ts`), so don't edit it
by hand; the tests fail when it's out of date. How the dialect works (classes, states, named
arguments, action functions) is in the README's DECORATE section.

Other properties and flags are accepted and ignored, so UZDoom code can be pasted in. Other
actions do nothing too, with a warning (in the browser console and the tests).

## Actions

Weapon state actions. Parameter names are UZDoom's (from its ZScript), for named arguments;
the ones in brackets can be left out. Notes say where it isn't UZDoom's or works differently.

| Action | Parameters | Notes |
|---|---|---|
| `A_AlertMonsters` | `[maxdist], [flags]` | Does nothing (no monsters). |
| `A_CheckReload` | none | Does nothing. |
| `A_CheckReloadDone` | none | RRWM's. Once the clip is full, the pool is empty or the reload was interrupted, jumps to `ReloadDone` (or `Ready` without one). |
| `A_ClearReFire` | none |  |
| `A_CustomPunch` | `damage, [norandom], [flags], [pufftype], [range], [lifesteal], [lifestealmax], [armorbonustype], [MeleeSound], [MissSound]` | Accepted, but melee doesn't hit anything yet. |
| `A_DryReFire` | none |  |
| `A_FireBullets` | `spread_xy, spread_z, numbullets, damageperbullet, [pufftype], [flags], [range], [missile], [Spawnheight], [Spawnofs_xy]` | Hitscan, traced by the server against where the shooter saw everyone. Range defaults to `Weapon.Range`. |
| `A_GunFlash` | `[flashlabel], [flags]` |  |
| `A_Jump` | `chance, label, ...` | Also takes numbered jumps (states on from here). |
| `A_JumpIf` | `expression, label` | Also takes numbered jumps. |
| `A_JumpIfNoAmmo` | `label` | Also takes numbered jumps. |
| `A_Light0` | none | Does nothing. |
| `A_Light1` | none | Does nothing. |
| `A_Light2` | none | Does nothing. |
| `A_Lower` | `[lowerspeed]` |  |
| `A_OverlayOffset` | `[layer], [wx], [wy], [flags]` | Only the weapon's layer (`PSP_WEAPON` or 0). |
| `A_OverlayRotate` | `layer, [degrees], [flags]` | Only the weapon's layer. On a 3D viewmodel this is its roll. |
| `A_PlaySound` | `[whattoplay], [slot], [volume], [looping], [attenuation], [local], [pitch]` | Looping isn't supported. |
| `A_Punch` | none | Accepted, but melee doesn't hit anything yet. |
| `A_Raise` | `[raisespeed]` |  |
| `A_Recoil` | `xyvel` | Does nothing. |
| `A_ReFire` | `[flash], [autoSwitch]` |  |
| `A_ReloadableWeaponReady` | `[flags]` | RRWM's. The same as `A_WeaponReady`. |
| `A_ReloadFullClip` | none | RRWM's. Fills the clip from the ammo pool. |
| `A_ReloadOneRound` | none | RRWM's. Moves one round from the pool into the clip. |
| `A_SetCrosshair` | `xhair` | Does nothing. |
| `A_SetSprite` | `sprite` | Not UZDoom's. Swaps the sprite, keeping the frame. |
| `A_StartSound` | `whattoplay, [slot], [flags], [volume], [attenuation], [pitch], [startTime]` | Looping isn't supported yet. |
| `A_WeaponOffset` | `[wx], [wy], [flags]` |  |
| `A_WeaponPose` | `[x], [y], [z], [pitch], [yaw], [roll], [flags]` | Not UZDoom's. The whole 3D viewmodel pose at once; omitted values reset (or stay, with `WOF_ADD`). |
| `A_WeaponReady` | `[flags]` | Also takes reload requests wherever it allows firing. |
| `A_ZoomFactor` | `[zoom], [flags]` |  |
| `A_ZoomToggle` | `[zoom]` | Not UZDoom's. Zooms to the factor (or `Weapon.ZoomFactor`), or back out. |
| `ResolveState` | `st` | ZScript's. Jumps to the label as found in the weapon that's running, so a base class's states can reach a child's `Ready`. |

## Properties

| Property | Value | Left out | What it does |
|---|---|---|---|
| `Tag` | "Name" | the class name | The name shown for it: the loadout menu, kill feed, F3 overlay and TrenchBroom. |
| `Weapon.AmmoType` | "Class" | none (no ammo needed) | The ammo Fire uses. |
| `Weapon.AmmoType2` | "Class" | none | The ammo AltFire uses. Shares the clip if it's the same type as `AmmoType`. |
| `Weapon.AmmoUse` | N | 1 | Rounds per Fire shot, from the clip if there is one. |
| `Weapon.AmmoUse2` | N | 1 | Rounds per AltFire shot. |
| `Weapon.AmmoGive` | N | 0 | Rounds of `AmmoType` that come with the weapon (also `Weapon.AmmoGive1`). |
| `Weapon.AmmoGive1` | N | 0 | Another name for `Weapon.AmmoGive`, as in UZDoom. |
| `Weapon.AmmoGive2` | N | 0 | Rounds of `AmmoType2` that come with the weapon. |
| `Weapon.ClipCapacity` | N | 0 (no clip: fires from the ammo pool, like Doom) | Gives the weapon a clip that reloads from the ammo pool (RRWM's reloading). |
| `Weapon.ReloadMode` | RM_SEMIAUTO \| RM_FULLAUTO \| RM_MANUAL | RM_SEMIAUTO | When it reloads on its own: `RM_FULLAUTO` after 10 tics in Ready unable to fire, `RM_MANUAL` only on the reload key. |
| `Weapon.SelectionOrder` | N | last | Which weapon to switch to when this one runs dry: lowest first, as in UZDoom. |
| `Weapon.SlotNumber` | 0-9 | no slot | The number key it's on, unless the player class's `Player.WeaponSlot` places it. |
| `Weapon.SlotPriority` | N | 32767 | Its place within its slot: lower comes first. |
| `Weapon.Slot` | Primary \| Sidearm | neither | Not UZDoom's. `Primary` offers it in the loadout menu. |
| `Weapon.Range` | units | 8192 (UZDoom's PLAYERMISSILERANGE) | How far its bullets go. `A_FireBullets`' range argument overrides it per shot. |
| `Weapon.Falloff` | near, far, fraction | no falloff | Not UZDoom's. Full damage up to `near` meters, blending to `fraction` × damage at `far`; a fraction over 1 climbs instead. |
| `Weapon.ZoomFactor` | factor | 2 | How far `A_ZoomFactor` and `A_ZoomToggle` zoom when given no factor. |
| `Weapon.ZoomSpread` | multiplier | 1 | Not UZDoom's. Multiplies `A_FireBullets`' spread while zoomed. |
| `Weapon.BobSpeed` | multiplier | 1 | How fast the gun bobs (1: Doom's 64-tic swing). |
| `Weapon.BobRangeX` | multiplier | 1 | How far the gun bobs sideways. |
| `Weapon.BobRangeY` | multiplier | 1 | How far the gun bobs up and down. |
| `Weapon.BobStyle` | Normal \| Inverse \| Alpha \| InverseAlpha \| Smooth \| InverseSmooth \| Quake | Normal | The bob's shape: UZDoom's, or Quake's (the gun pushes along the view). |
| `Player.StartItem` | "Class", amount | none | What the class spawns with, as in UZDoom. Only weapons and ammo for now. |
| `Player.WeaponSlot` | slot, "Class", ... | slots from `Weapon.SlotNumber` | Fills a number key's slot for this class, as in UZDoom. |
| `Player.MaxHealth` | N | 100 | Health on spawning, and the cap for health pickups without their own. |
| `Player.ViewBob` | 0-1.5 | 0 | How much the camera bobs while walking. |
| `Player.ViewBobSpeed` | tics | 20 | Tics per camera bob cycle, as in UZDoom (higher is slower). |
| `Player.ViewBobStyle` | Doom \| Quake | Doom | Not UZDoom's. The camera bob's shape. |
| `Player.MoveType` | Quake \| Doom | Quake | Not UZDoom's. QuakeWorld's movement (per-second values) or Doom's (per-tic thrust and friction). |
| `Player.MaxSpeed` | units/s | 320 | Quake: top running speed. |
| `Player.Accelerate` | N | 10 | Quake: ground acceleration. |
| `Player.AirAccelerate` | N | 1 | Quake: air acceleration. |
| `Player.AirWishCap` | units/s | 0 (no cap) | Quake: caps the speed you can wish for in the air (QuakeWorld's is 30), which is what makes air strafing work. |
| `Player.Friction` | N | 6 | Quake: ground friction. |
| `Player.StopSpeed` | units/s | 100 | Quake: below this speed, friction acts as if you were going this fast, so you stop quickly. |
| `Player.Thrust` | units/tic | 1.5625 | Doom: how hard you push each tic. |
| `Player.DoomFriction` | 0-1 | 0.90625 | Doom: the share of speed kept each tic on the ground. |
| `Player.AirControl` | N | 1/256 | Doom: how much of `Thrust` works in the air, as UZDoom's `sv_aircontrol`. |
| `Player.DoomAirFriction` | 0-1 | 0 (UZDoom's, from AirControl) | Doom: the share of speed kept each tic in the air. |
| `Player.NormalizeMove` | 0 \| 1 | 1 | Doom: 1 makes diagonals no faster than straight; 0 lets forward and side add up (about 1.41 times). |
| `Player.Gravity` | units/s² | 800 | How fast you fall. |
| `Player.JumpZ` | units/s | 270 | Upward speed of a jump. |
| `Player.AutoJump` | 0 \| 1 | 1 | 1: holding jump keeps hopping. 0: each jump needs a new press (it buffers, as in QuakeWorld). |
| `Player.JumpAccel` | 0 \| 1 | 0 | 1: ground acceleration on the takeoff tic, so a standing jump with forward held still moves. |
| `Player.MaxHopSpeed` | units/s | 0 (none) | Caps horizontal speed on each jump. |
| `Player.AirStepUp` | 0 \| 1 | 0 | 1: steps up ledges in the air while not rising, like Quake 3. |
| `Player.HopSoftCap` | × MaxSpeed | 0 (off) | Squake's soft cap: past this speed, each jump keeps only `HopSoftCapKeep` of the extra. |
| `Player.HopSoftCapKeep` | 0-1 | 1 | The share of speed over `HopSoftCap` a jump keeps. |
| `Player.HopHardCap` | × MaxSpeed | 0 (off) | Squake's hard cap: a jump never leaves you faster than this. |
| `Player.StepHeight` | units | 18 | The highest step you walk up. |
| `Player.Radius` | units | 14 | Half the player's width (UZDoom uses the actor's `Radius`). |
| `Player.Height` | units | 56 | The player's height (UZDoom uses the actor's `Height`). |
| `Player.ViewHeight` | units | 50 | Eye height above the feet. |
| `Inventory.Amount` | N | 1 | How much a health or ammo pickup gives. |
| `Inventory.MaxAmount` | N | no cap (health: the player's max) | The most of this ammo you can carry, or the health a pickup heals up to. |
| `Inventory.RespawnTics` | tics | 1050 (30 s, as in UZDoom) | How long a taken item takes to come back. |
| `Inventory.PickupMessage` | "Text" | none | Shown to whoever picks it up. |
| `Inventory.PickupSound` | "sound" | none | Played for whoever picks it up (a SNDINFO name). |
| `Ammo.BackpackAmount` | N | 0 | How much of this ammo a `BackpackItem` gives. |
| `Armor.SaveAmount` | N | 0 | Armor points a `BasicArmorPickup` sets, or a `BasicArmorBonus` adds. |
| `Armor.SavePercent` | 0-100 | 0 | The share of each hit the armor absorbs. |
| `Armor.MaxSaveAmount` | N | 0 | The most armor a `BasicArmorBonus` adds up to. |

## Flags

| Flag | Left out | What it does |
|---|---|---|
| `+INVENTORY.ALWAYSPICKUP` | off | Takes the item even when it gives nothing (Doom's soulsphere and bonuses). |
| `+WEAPON.DONTBOB` | off | Holds the gun still: no weapon bob. |

## Constants

Same values as UZDoom, so pasted code keeps working.

- **WRF**: `WRF_NOBOB` 1, `WRF_NOSWITCH` 2, `WRF_NOPRIMARY` 4, `WRF_NOSECONDARY` 8, `WRF_NOFIRE` 12, `WRF_ALLOWRELOAD` 16, `WRF_ALLOWZOOM` 32, `WRF_DISABLESWITCH` 64, `WRF_ALLOWUSER1` 128, `WRF_ALLOWUSER2` 256, `WRF_ALLOWUSER3` 512, `WRF_ALLOWUSER4` 1024
- **FBF**: `FBF_USEAMMO` 1, `FBF_NORANDOM` 2, `FBF_EXPLICITANGLE` 4, `FBF_NOPITCH` 8, `FBF_NOFLASH` 16, `FBF_NORANDOMPUFFZ` 32, `FBF_DOOMDAMAGE` 65536
- **WOF**: `WOF_KEEPX` 1, `WOF_KEEPY` 2, `WOF_ADD` 4, `WOF_INTERPOLATE` 8, `WOF_RELATIVE` 16, `WOF_ZEROY` 32
- **PSP**: `PSP_WEAPON` 1, `PSP_FLASH` 1000
- **ZOOM**: `ZOOM_INSTANT` 1, `ZOOM_NOSCALETURNING` 2
- **AMF**: `AMF_TARGETEMITTER` 1, `AMF_TARGETNONPLAYER` 2, `AMF_EMITFROMTARGET` 4
- **CHAN**: `CHAN_AUTO` 0, `CHAN_WEAPON` 1, `CHAN_VOICE` 2, `CHAN_ITEM` 3, `CHAN_BODY` 4
- **CHANF**: `CHANF_DEFAULT` 0, `CHANF_LOOP` 256, `CHANF_NOSTOP` 4096, `CHANF_OVERLAP` 8192
- **ATTN**: `ATTN_NONE` 0, `ATTN_NORM` 1, `ATTN_IDLE` 1.001, `ATTN_STATIC` 3
- **RM**: `RM_FULLAUTO` 0, `RM_SEMIAUTO` 1, `RM_MANUAL` 2
