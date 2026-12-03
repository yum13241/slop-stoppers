// What DECORATE can say to this engine, for docs/decorate-reference.md (npm run reference writes
// it). Actions and constants come from the weapon code itself (sim/weapons.ts); properties and
// flags are listed here, because the code reads them wherever it needs them. tests/reference.test.ts
// checks that every property the code reads is listed and every listed one is still read.

export interface PropertyDoc
{
	/** As written in DECORATE. */
	name: string;
	/** What follows the name; empty for flags. */
	args: string;
	/** What it does when left out. */
	fallback: string;
	about: string;
}

export const DECORATE_PROPERTIES: readonly PropertyDoc[] = [
	{ name: "Tag", args: "\"Name\"", fallback: "the class name", about: "The name shown for it: the loadout menu, kill feed, F3 overlay and TrenchBroom." },

	{ name: "Weapon.AmmoType", args: "\"Class\"", fallback: "none (no ammo needed)", about: "The ammo Fire uses." },
	{ name: "Weapon.AmmoType2", args: "\"Class\"", fallback: "none", about: "The ammo AltFire uses. Shares the clip if it's the same type as `AmmoType`." },
	{ name: "Weapon.AmmoUse", args: "N", fallback: "1", about: "Rounds per Fire shot, from the clip if there is one." },
	{ name: "Weapon.AmmoUse2", args: "N", fallback: "1", about: "Rounds per AltFire shot." },
	{ name: "Weapon.AmmoGive", args: "N", fallback: "0", about: "Rounds of `AmmoType` that come with the weapon (also `Weapon.AmmoGive1`)." },
	{ name: "Weapon.AmmoGive1", args: "N", fallback: "0", about: "Another name for `Weapon.AmmoGive`, as in UZDoom." },
	{ name: "Weapon.AmmoGive2", args: "N", fallback: "0", about: "Rounds of `AmmoType2` that come with the weapon." },
	{ name: "Weapon.ClipCapacity", args: "N", fallback: "0 (no clip: fires from the ammo pool, like Doom)", about: "Gives the weapon a clip that reloads from the ammo pool (RRWM's reloading)." },
	{ name: "Weapon.ReloadMode", args: "RM_SEMIAUTO | RM_FULLAUTO | RM_MANUAL", fallback: "RM_SEMIAUTO", about: "When it reloads on its own: `RM_FULLAUTO` after 10 tics in Ready unable to fire, `RM_MANUAL` only on the reload key." },
	{ name: "Weapon.SelectionOrder", args: "N", fallback: "last", about: "Which weapon to switch to when this one runs dry: lowest first, as in UZDoom." },
	{ name: "Weapon.SlotNumber", args: "0-9", fallback: "no slot", about: "The number key it's on, unless the player class's `Player.WeaponSlot` places it." },
	{ name: "Weapon.SlotPriority", args: "N", fallback: "32767", about: "Its place within its slot: lower comes first." },
	{ name: "Weapon.Slot", args: "Primary | Sidearm", fallback: "neither", about: "Not UZDoom's. `Primary` offers it in the loadout menu." },
	{ name: "Weapon.Range", args: "units", fallback: "8192 (UZDoom's PLAYERMISSILERANGE)", about: "How far its bullets go. `A_FireBullets`' range argument overrides it per shot." },
	{ name: "Weapon.Falloff", args: "near, far, fraction", fallback: "no falloff", about: "Not UZDoom's. Full damage up to `near` meters, blending to `fraction` × damage at `far`; a fraction over 1 climbs instead." },
	{ name: "Weapon.ZoomFactor", args: "factor", fallback: "2", about: "How far `A_ZoomFactor` and `A_ZoomToggle` zoom when given no factor." },
	{ name: "Weapon.ZoomSpread", args: "multiplier", fallback: "1", about: "Not UZDoom's. Multiplies `A_FireBullets`' spread while zoomed." },
	{ name: "Weapon.BobSpeed", args: "multiplier", fallback: "1", about: "How fast the gun bobs (1: Doom's 64-tic swing)." },
	{ name: "Weapon.BobRangeX", args: "multiplier", fallback: "1", about: "How far the gun bobs sideways." },
	{ name: "Weapon.BobRangeY", args: "multiplier", fallback: "1", about: "How far the gun bobs up and down." },
	{ name: "Weapon.BobStyle", args: "Normal | Inverse | Alpha | InverseAlpha | Smooth | InverseSmooth | Quake", fallback: "Normal", about: "The bob's shape: UZDoom's, or Quake's (the gun pushes along the view)." },

	{ name: "Player.StartItem", args: "\"Class\", amount", fallback: "none", about: "What the class spawns with, as in UZDoom. Only weapons and ammo for now." },
	{ name: "Player.WeaponSlot", args: "slot, \"Class\", ...", fallback: "slots from `Weapon.SlotNumber`", about: "Fills a number key's slot for this class, as in UZDoom." },
	{ name: "Player.MaxHealth", args: "N", fallback: "100", about: "Health on spawning, and the cap for health pickups without their own." },
	{ name: "Player.ViewBob", args: "0-1.5", fallback: "0", about: "How much the camera bobs while walking." },
	{ name: "Player.ViewBobSpeed", args: "tics", fallback: "20", about: "Tics per camera bob cycle, as in UZDoom (higher is slower)." },
	{ name: "Player.ViewBobStyle", args: "Doom | Quake", fallback: "Doom", about: "Not UZDoom's. The camera bob's shape." },
	{ name: "Player.MoveType", args: "Quake | Doom", fallback: "Quake", about: "Not UZDoom's. QuakeWorld's movement (per-second values) or Doom's (per-tic thrust and friction)." },
	{ name: "Player.MaxSpeed", args: "units/s", fallback: "320", about: "Quake: top running speed." },
	{ name: "Player.Accelerate", args: "N", fallback: "10", about: "Quake: ground acceleration." },
	{ name: "Player.AirAccelerate", args: "N", fallback: "1", about: "Quake: air acceleration." },
	{ name: "Player.AirWishCap", args: "units/s", fallback: "0 (no cap)", about: "Quake: caps the speed you can wish for in the air (QuakeWorld's is 30), which is what makes air strafing work." },
	{ name: "Player.Friction", args: "N", fallback: "6", about: "Quake: ground friction." },
	{ name: "Player.StopSpeed", args: "units/s", fallback: "100", about: "Quake: below this speed, friction acts as if you were going this fast, so you stop quickly." },
	{ name: "Player.Thrust", args: "units/tic", fallback: "1.5625", about: "Doom: how hard you push each tic." },
	{ name: "Player.DoomFriction", args: "0-1", fallback: "0.90625", about: "Doom: the share of speed kept each tic on the ground." },
	{ name: "Player.AirControl", args: "N", fallback: "1/256", about: "Doom: how much of `Thrust` works in the air, as UZDoom's `sv_aircontrol`." },
	{ name: "Player.DoomAirFriction", args: "0-1", fallback: "0 (UZDoom's, from AirControl)", about: "Doom: the share of speed kept each tic in the air." },
	{ name: "Player.NormalizeMove", args: "0 | 1", fallback: "1", about: "Doom: 1 makes diagonals no faster than straight; 0 lets forward and side add up (about 1.41 times)." },
	{ name: "Player.Gravity", args: "units/s²", fallback: "800", about: "How fast you fall." },
	{ name: "Player.JumpZ", args: "units/s", fallback: "270", about: "Upward speed of a jump." },
	{ name: "Player.AutoJump", args: "0 | 1", fallback: "1", about: "1: holding jump keeps hopping. 0: each jump needs a new press (it buffers, as in QuakeWorld)." },
	{ name: "Player.JumpAccel", args: "0 | 1", fallback: "0", about: "1: ground acceleration on the takeoff tic, so a standing jump with forward held still moves." },
	{ name: "Player.MaxHopSpeed", args: "units/s", fallback: "0 (none)", about: "Caps horizontal speed on each jump." },
	{ name: "Player.AirStepUp", args: "0 | 1", fallback: "0", about: "1: steps up ledges in the air while not rising, like Quake 3." },
	{ name: "Player.HopSoftCap", args: "× MaxSpeed", fallback: "0 (off)", about: "Squake's soft cap: past this speed, each jump keeps only `HopSoftCapKeep` of the extra." },
	{ name: "Player.HopSoftCapKeep", args: "0-1", fallback: "1", about: "The share of speed over `HopSoftCap` a jump keeps." },
	{ name: "Player.HopHardCap", args: "× MaxSpeed", fallback: "0 (off)", about: "Squake's hard cap: a jump never leaves you faster than this." },
	{ name: "Player.StepHeight", args: "units", fallback: "18", about: "The highest step you walk up." },
	{ name: "Player.Radius", args: "units", fallback: "14", about: "Half the player's width (UZDoom uses the actor's `Radius`)." },
	{ name: "Player.Height", args: "units", fallback: "56", about: "The player's height (UZDoom uses the actor's `Height`)." },
	{ name: "Player.ViewHeight", args: "units", fallback: "50", about: "Eye height above the feet." },

	{ name: "Inventory.Amount", args: "N", fallback: "1", about: "How much a health or ammo pickup gives." },
	{ name: "Inventory.MaxAmount", args: "N", fallback: "no cap (health: the player's max)", about: "The most of this ammo you can carry, or the health a pickup heals up to." },
	{ name: "Inventory.RespawnTics", args: "tics", fallback: "1050 (30 s, as in UZDoom)", about: "How long a taken item takes to come back." },
	{ name: "Inventory.PickupMessage", args: "\"Text\"", fallback: "none", about: "Shown to whoever picks it up." },
	{ name: "Inventory.PickupSound", args: "\"sound\"", fallback: "none", about: "Played for whoever picks it up (a SNDINFO name)." },
	{ name: "Ammo.BackpackAmount", args: "N", fallback: "0", about: "How much of this ammo a `BackpackItem` gives." },
	{ name: "Armor.SaveAmount", args: "N", fallback: "0", about: "Armor points a `BasicArmorPickup` sets, or a `BasicArmorBonus` adds." },
	{ name: "Armor.SavePercent", args: "0-100", fallback: "0", about: "The share of each hit the armor absorbs." },
	{ name: "Armor.MaxSaveAmount", args: "N", fallback: "0", about: "The most armor a `BasicArmorBonus` adds up to." },
];

export const DECORATE_FLAGS: readonly PropertyDoc[] = [
	{ name: "+INVENTORY.ALWAYSPICKUP", args: "", fallback: "off", about: "Takes the item even when it gives nothing (Doom's soulsphere and bonuses)." },
	{ name: "+WEAPON.DONTBOB", args: "", fallback: "off", about: "Holds the gun still: no weapon bob." },
];

/**
 * What the reference says about an action beside its parameters: where it isn't UZDoom's, or
 * differs from it. Keyed by name as written; tests/reference.test.ts checks each is an action.
 */
export const ACTION_NOTES: Readonly<Record<string, string>> = {
	A_WeaponReady: "Also takes reload requests wherever it allows firing.",
	ResolveState: "ZScript's. Jumps to the label as found in the weapon that's running, so a base class's states can reach a child's `Ready`.",
	A_ReloadableWeaponReady: "RRWM's. The same as `A_WeaponReady`.",
	A_ReloadFullClip: "RRWM's. Fills the clip from the ammo pool.",
	A_ReloadOneRound: "RRWM's. Moves one round from the pool into the clip.",
	A_CheckReloadDone: "RRWM's. Once the clip is full, the pool is empty or the reload was interrupted, jumps to `ReloadDone` (or `Ready` without one).",
	A_CheckReload: "Does nothing.",
	A_Jump: "Also takes numbered jumps (states on from here).",
	A_JumpIf: "Also takes numbered jumps.",
	A_JumpIfNoAmmo: "Also takes numbered jumps.",
	A_FireBullets: "Hitscan, traced by the server against where the shooter saw everyone. Range defaults to `Weapon.Range`.",
	A_CustomPunch: "Accepted, but melee doesn't hit anything yet.",
	A_Punch: "Accepted, but melee doesn't hit anything yet.",
	A_StartSound: "Looping isn't supported yet.",
	A_PlaySound: "Looping isn't supported.",
	A_OverlayOffset: "Only the weapon's layer (`PSP_WEAPON` or 0).",
	A_OverlayRotate: "Only the weapon's layer. On a 3D viewmodel this is its roll.",
	A_ZoomToggle: "Not UZDoom's. Zooms to the factor (or `Weapon.ZoomFactor`), or back out.",
	A_SetSprite: "Not UZDoom's. Swaps the sprite, keeping the frame.",
	A_WeaponPose: "Not UZDoom's. The whole 3D viewmodel pose at once; omitted values reset (or stay, with `WOF_ADD`).",
	A_Light0: "Does nothing.",
	A_Light1: "Does nothing.",
	A_Light2: "Does nothing.",
	A_SetCrosshair: "Does nothing.",
	A_AlertMonsters: "Does nothing (no monsters).",
	A_Recoil: "Does nothing.",
};
