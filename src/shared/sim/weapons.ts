// The first-person weapon state machine, shared by client prediction and the server.
// It follows UZDoom's psprite rules closely (each tic the frames advance first, then fire and
// switching are checked against what A_WeaponReady allowed in the current frame; A_Raise/A_Lower
// move the weapon between WEAPONBOTTOM and WEAPONTOP), plus our
// additions: a switch window that stays open until Ready, RRWM-style clips and reloading, and zoom spread.
import { ActionSignature, ClassInfo, CompiledState, FunctionInfo, STOP, findState, isDescendant } from "../defs/compile";
import { ActionCall } from "../defs/decorate";
import { Value, evaluate } from "../defs/expr";
import { SimRandom } from "./random";

export const TICRATE = 35;
export const WEAPON_TOP = 32;
export const WEAPON_BOTTOM = 128;
/** Twice Doom's 6, so a switch (96 units down, then up) takes about half a second. Units per tic. */
export const DEFAULT_SWITCH_SPEED = 12;
/**
 * How far a player's bullet goes before it simply stops existing: UZDoom's PLAYERMISSILERANGE,
 * A_FireBullets' default (vanilla Doom's MISSILERANGE was 2048). Map units (32 per meter).
 */
export const MISSILE_RANGE = 8192;
const UNITS_PER_METER = 32;

// Same values as UZDoom so pasted code keeps working.
export const WEAPON_CONSTANTS: ReadonlyMap<string, Value> = new Map<string, Value>([
	["WRF_NOBOB", 1],
	["WRF_NOSWITCH", 2],
	["WRF_NOPRIMARY", 4],
	["WRF_NOSECONDARY", 8],
	["WRF_NOFIRE", 12],
	["WRF_ALLOWRELOAD", 16],
	["WRF_ALLOWZOOM", 32],
	["WRF_DISABLESWITCH", 64],
	["WRF_ALLOWUSER1", 128],
	["WRF_ALLOWUSER2", 256],
	["WRF_ALLOWUSER3", 512],
	["WRF_ALLOWUSER4", 1024],
	["FBF_USEAMMO", 1],
	["FBF_NORANDOM", 2],
	["FBF_EXPLICITANGLE", 4],
	["FBF_NOPITCH", 8],
	["FBF_NOFLASH", 16],
	["FBF_NORANDOMPUFFZ", 32],
	["FBF_DOOMDAMAGE", 1 << 16],
	["WOF_KEEPX", 1],
	["WOF_KEEPY", 2],
	["WOF_ADD", 4],
	["WOF_INTERPOLATE", 8],
	["WOF_RELATIVE", 16],
	["WOF_ZEROY", 32],
	// Layers. We only have the weapon's; actions aimed at any other layer do nothing.
	["PSP_WEAPON", 1],
	["PSP_FLASH", 1000],
	["ZOOM_INSTANT", 1],
	["ZOOM_NOSCALETURNING", 2],
	["AMF_TARGETEMITTER", 1],
	["AMF_TARGETNONPLAYER", 2],
	["AMF_EMITFROMTARGET", 4],
	["CHAN_AUTO", 0],
	["CHAN_WEAPON", 1],
	["CHAN_VOICE", 2],
	["CHAN_ITEM", 3],
	["CHAN_BODY", 4],
	// A_StartSound flags and attenuations. Only OVERLAP and NOSTOP do anything yet.
	["CHANF_DEFAULT", 0],
	["CHANF_LOOP", 256],
	["CHANF_NOSTOP", 4096],
	["CHANF_OVERLAP", 8192],
	["ATTN_NONE", 0],
	["ATTN_NORM", 1],
	["ATTN_IDLE", 1.001],
	["ATTN_STATIC", 3],
	// Weapon.ReloadMode, RRWM's EReloadMode.
	["RM_FULLAUTO", 0],
	["RM_SEMIAUTO", 1],
	["RM_MANUAL", 2],
]);

/** Reloads by itself after sitting in Ready unable to fire for AUTO_RELOAD_DELAY tics (and as RM_SEMIAUTO). */
export const RM_FULLAUTO = 0;
/** Reloads when you press fire on a clip that can't fire (RRWM's default). */
export const RM_SEMIAUTO = 1;
/** Only reloads when you press reload. */
export const RM_MANUAL = 2;
/** RRWM's AUTORELOAD_DELAY. */
const AUTO_RELOAD_DELAY = 10;

const WRF = {
	NOBOB: 1,
	NOSWITCH: 2,
	NOPRIMARY: 4,
	NOSECONDARY: 8,
	ALLOWZOOM: 32,
	DISABLESWITCH: 64,
};

export interface WeaponInput
{
	fire: boolean;
	altFire: boolean;
	zoom: boolean;
	reload?: boolean;
}

export type WeaponEvent =
	| { type: "hitscan"; weapon: string; bullets: { yaw: number; pitch: number; damage: number }[]; alt: boolean; /** meters */ range: number }
	| { type: "melee"; weapon: string; damage: number; range: number }
	/**
	 * rounds: which rounds of the clip the shot used, counting from the bottom (0 is the last one
	 * to fire). The viewmodel fires round N from muzzle N mod the number of muzzles, so a
	 * double-barrel's barrels flash one at a time. Absent: every muzzle (no clip, or A_GunFlash).
	 */
	| { type: "flash"; weapon: string; rounds?: number[] }
	/**
	 * A_StartSound. channel 0 (CHAN_AUTO) never cuts anything off; any other channel stops the
	 * sound already playing on it unless flags has CHANF_OVERLAP. pitch multiplies SNDINFO's.
	 */
	| { type: "sound"; name: string; channel: number; flags: number; volume: number; attenuation: number; pitch: number }
	| { type: "zoom"; factor: number }
	| { type: "switched"; weapon: string };

/** refire only matters for "the first shot is exact"; it stops here instead of growing forever. */
const MAX_REFIRE = 255;

/**
 * RRWM's reload sequence, for loading one round at a time: pressing reload again stops it, and
 * firing (when there's enough loaded) breaks out of it into FireReload.
 */
export type ReloadSequence = "none" | "inProgress" | "interruptible" | "interrupted" | "finished";

/** A weapon in someone's inventory, with the state that has to survive being holstered. */
export class HeldWeapon
{
	/** Rounds in the gun (RRWM's clip). It survives being holstered, so switching can't skip a reload. */
	clip: number;
	/** Weapon.ClipCapacity. 0 means no clip: the weapon fires straight from the ammo pool, like Doom's. */
	readonly clipCapacity: number;
	/** Weapon.ReloadMode: RM_FULLAUTO, RM_SEMIAUTO (the default, as in RRWM) or RM_MANUAL. */
	readonly reloadMode: number;
	/** Only weapons that fire single bullets (A_FireBullets with count 1) use the refire count. */
	readonly tracksRefire: boolean;
	autoReloadTimer = 0;
	sequence: ReloadSequence = "none";

	constructor(readonly info: ClassInfo)
	{
		this.clipCapacity = Math.max(0, Number(info.properties.get("weapon.clipcapacity")?.[0] ?? 0));
		this.clip = this.clipCapacity;
		this.reloadMode = Number(info.properties.get("weapon.reloadmode")?.[0] ?? RM_SEMIAUTO);
		// A count that comes from a function's parameter could be 1, so it counts.
		this.tracksRefire = info.states.some((state) => someCall(info, state.actions, (action) =>
		{
			if (action.name.toLowerCase() !== "a_firebullets")
				return false;
			const count = action.args[2];
			return !count || count.kind !== "number" || count.value === 1;
		}));
	}
}

/** Whether any of these calls, or any call inside the action functions they use, passes the test. */
export function someCall(info: ClassInfo, calls: readonly ActionCall[], test: (call: ActionCall) => boolean, seen = new Set<string>()): boolean
{
	return calls.some((call) =>
	{
		if (test(call))
			return true;
		const key = call.name.toLowerCase();
		const fn = info.functions.get(key);
		if (!fn || seen.has(key))
			return false;
		seen.add(key);
		return someCall(info, fn.body, test, seen);
	});
}

/** The weapon sprite layer: which state it's in and where it sits on screen. */
export interface PSprite
{
	state: CompiledState | null;
	tics: number;
	sprite: string;
	frame: string;
	/** Doom units: x is sideways, y is height (WEAPON_TOP when fully raised). */
	x: number;
	y: number;
	/** Not UZDoom's, for 3D viewmodels (A_WeaponPose): forward, away from the camera, in the same units as x. */
	z: number;
	/** Not UZDoom's, for 3D viewmodels: degrees, set by A_WeaponPose (roll by A_OverlayRotate too). */
	pitch: number;
	yaw: number;
	roll: number;
}

/**
 * Everything a tic reads and writes, as plain data. The server sends the player's own copy, and
 * the client compares it with what it predicted; on a mismatch it loads this and replays.
 */
export interface WeaponState
{
	weapons: { name: string; clip: number; autoReloadTimer: number; sequence: ReloadSequence }[];
	ammo: [string, number][];
	ready: string | null;
	pending: string | null;
	/** psprite, with its state as an index into the ready weapon's states. */
	psprite: Omit<PSprite, "state"> & { state: number | null };
	refire: number;
	zoomFactor: number;
	bob: boolean;
	tics: number;
	random: number;
	readyFlags: number | null;
	switchWindow: boolean;
	firingAlt: boolean;
	lastAttack: "fire" | "dry" | null;
	input: WeaponInput;
	previousInput: WeaponInput;
}

/** An argument left out, or skipped by a named one, is undefined: the action uses its default. */
type ActionFn = (user: WeaponUser, args: (Value | undefined)[]) => void;

const ACTIONS = new Map<string, ActionFn>();
/** Every action's name as written (A_FireBullets), by its lowercase name: for the DECORATE reference. */
export const WEAPON_ACTION_NAMES: ReadonlyMap<string, string> = new Map<string, string>();

function action(name: string, fn: ActionFn): void
{
	ACTIONS.set(name.toLowerCase(), fn);
	(WEAPON_ACTION_NAMES as Map<string, string>).set(name.toLowerCase(), name);
}

/**
 * Parameter names, for named arguments (A_FireBullets(3, 1, 1, 16, flags: 0)). UZDoom's and RRWM's
 * actions use the names from their ZScript declarations. An action missing from here only takes
 * arguments in order.
 */
const SIGNATURES: Record<string, ActionSignature> = {
	A_WeaponReady: { params: ["flags"], required: 0 },
	A_ReloadableWeaponReady: { params: ["flags"], required: 0 },
	A_Raise: { params: ["raisespeed"], required: 0 },
	A_Lower: { params: ["lowerspeed"], required: 0 },
	A_FireBullets: { params: ["spread_xy", "spread_z", "numbullets", "damageperbullet", "pufftype", "flags", "range", "missile", "Spawnheight", "Spawnofs_xy"], required: 4 },
	A_CustomPunch: { params: ["damage", "norandom", "flags", "pufftype", "range", "lifesteal", "lifestealmax", "armorbonustype", "MeleeSound", "MissSound"], required: 1 },
	A_Punch: { params: [], required: 0 },
	A_ReFire: { params: ["flash", "autoSwitch"], required: 0 },
	A_DryReFire: { params: [], required: 0 },
	A_ClearReFire: { params: [], required: 0 },
	A_GunFlash: { params: ["flashlabel", "flags"], required: 0 },
	A_ZoomFactor: { params: ["zoom", "flags"], required: 0 },
	A_ReloadFullClip: { params: [], required: 0 },
	A_ReloadOneRound: { params: [], required: 0 },
	A_CheckReloadDone: { params: [], required: 0 },
	A_JumpIf: { params: ["expression", "label"], required: 2 },
	A_JumpIfNoAmmo: { params: ["label"], required: 1 },
	A_Jump: { params: ["chance", "label"], required: 2, varargs: true },
	ResolveState: { params: ["st"], required: 1 },
	A_WeaponOffset: { params: ["wx", "wy", "flags"], required: 0 },
	A_OverlayOffset: { params: ["layer", "wx", "wy", "flags"], required: 0 },
	A_OverlayRotate: { params: ["layer", "degrees", "flags"], required: 1 },
	A_StartSound: { params: ["whattoplay", "slot", "flags", "volume", "attenuation", "pitch", "startTime"], required: 1 },
	A_PlaySound: { params: ["whattoplay", "slot", "volume", "looping", "attenuation", "local", "pitch"], required: 0 },
	A_Light0: { params: [], required: 0 },
	A_Light1: { params: [], required: 0 },
	A_Light2: { params: [], required: 0 },
	A_SetCrosshair: { params: ["xhair"], required: 1 },
	A_Recoil: { params: ["xyvel"], required: 1 },
	A_CheckReload: { params: [], required: 0 },
	A_AlertMonsters: { params: ["maxdist", "flags"], required: 0 },
	// Not UZDoom's.
	A_ZoomToggle: { params: ["zoom"], required: 0 },
	A_SetSprite: { params: ["sprite"], required: 1 },
	A_WeaponPose: { params: ["x", "y", "z", "pitch", "yaw", "roll", "flags"], required: 0 },
};

/** Every action the sim implements (lowercase), with its parameters if they can be named. */
export const KNOWN_WEAPON_ACTIONS: ReadonlyMap<string, ActionSignature | null> = new Map<string, ActionSignature | null>();

export class WeaponUser
{
	readonly weapons = new Map<string, HeldWeapon>();
	readonly ammo = new Map<string, number>();
	readonly events: WeaponEvent[] = [];

	ready: HeldWeapon | null = null;
	pending: HeldWeapon | null = null;
	readonly psprite: PSprite = { state: null, tics: 0, sprite: "TNT1", frame: "A", x: 0, y: WEAPON_BOTTOM, z: 0, pitch: 0, yaw: 0, roll: 0 };

	refire = 0;
	zoomFactor = 1;
	/** Whether the current frame called A_WeaponReady without WRF_NOBOB, as in UZDoom: no bobbing while firing. */
	bob = false;
	/** Tics simulated so far; the client uses it to time model animations exactly. */
	tics = 0;
	/**
	 * Every state entered since the client last looked, including ones that last 0 tics or get
	 * jumped out of in the same tic (A_ReFire looping back to Fire). Animation needs all of them.
	 */
	readonly entered: { weapon: ClassInfo; state: CompiledState }[] = [];
	switchSpeed = DEFAULT_SWITCH_SPEED;
	/**
	 * Whether select() takes a weapon with no ammo at all, loaded or in reserve. Off by default,
	 * as Zandronum offers it: switching to an empty gun mid-fight only gets you killed.
	 */
	selectEmpty = false;
	/**
	 * Doom's switch on empty: trying to fire a weapon with nothing loaded and nothing to load
	 * switches to the best one that has ammo (lowest Weapon.SelectionOrder). Off by default for
	 * endless FFA, where you'd rather keep your primary out and go for the ammo box you can see,
	 * so the gun just clicks.
	 */
	autoSwitch = false;
	/**
	 * For measuring tools: A_ReFire acts as if fire were let go, while A_WeaponReady still sees it
	 * held. That's a player tapping as fast as the gun allows, never holding through A_ReFire.
	 */
	tapping = false;

	/** What A_WeaponReady allowed in the current frame; cleared on entering any other frame, as in UZDoom. */
	private readyFlags: number | null = null;
	private switchWindow = false;
	private firingAlt = false;
	/** Whether the last attack fired or dry-fired: picks DryFireCooldown, and gates A_DryReFire. */
	private lastAttack: "fire" | "dry" | null = null;
	private input: WeaponInput = { fire: false, altFire: false, zoom: false };
	private previousInput: WeaponInput = { fire: false, altFire: false, zoom: false };
	private stateSerial = 0;

	constructor(readonly random: SimRandom, private readonly classes: ReadonlyMap<string, ClassInfo>)
	{
	}

	save(): WeaponState
	{
		const { state, ...sprite } = this.psprite;
		return {
			weapons: [...this.weapons.values()].map((held) => ({ name: held.info.name, clip: held.clip, autoReloadTimer: held.autoReloadTimer, sequence: held.sequence })),
			ammo: [...this.ammo],
			ready: this.ready?.info.name ?? null,
			pending: this.pending?.info.name ?? null,
			psprite: { ...sprite, state: state?.index ?? null },
			refire: this.refire,
			zoomFactor: this.zoomFactor,
			bob: this.bob,
			tics: this.tics,
			random: this.random.state,
			readyFlags: this.readyFlags,
			switchWindow: this.switchWindow,
			firingAlt: this.firingAlt,
			lastAttack: this.lastAttack,
			input: { ...this.input },
			previousInput: { ...this.previousInput },
		};
	}

	load(state: WeaponState): void
	{
		this.weapons.clear();
		for (const saved of state.weapons)
		{
			const held = this.give(saved.name);
			held.clip = saved.clip;
			held.autoReloadTimer = saved.autoReloadTimer;
			held.sequence = saved.sequence;
		}
		this.ammo.clear();
		for (const [key, amount] of state.ammo)
			this.ammo.set(key, amount);
		this.ready = state.ready ? this.weapons.get(state.ready.toLowerCase()) ?? null : null;
		this.pending = state.pending ? this.weapons.get(state.pending.toLowerCase()) ?? null : null;
		const { state: index, ...sprite } = state.psprite;
		Object.assign(this.psprite, sprite, { state: index === null || !this.ready ? null : this.ready.info.states[index] ?? null });
		this.refire = state.refire;
		this.zoomFactor = state.zoomFactor;
		this.bob = state.bob;
		this.tics = state.tics;
		this.random.state = state.random;
		this.readyFlags = state.readyFlags;
		this.switchWindow = state.switchWindow;
		this.firingAlt = state.firingAlt;
		this.lastAttack = state.lastAttack;
		this.input = { ...state.input };
		this.previousInput = { ...state.previousInput };
	}

	give(className: string): HeldWeapon
	{
		const info = this.classes.get(className.toLowerCase());
		if (!info || !isDescendant(info, "Weapon"))
			throw new Error(`'${className}' isn't a weapon class`);
		let held = this.weapons.get(info.name.toLowerCase());
		if (!held)
		{
			held = new HeldWeapon(info);
			this.weapons.set(info.name.toLowerCase(), held);
		}
		return held;
	}

	giveAmmo(className: string, amount: number): void
	{
		const info = this.classes.get(className.toLowerCase());
		const max = Number(info?.properties.get("inventory.maxamount")?.[0] ?? Infinity);
		const key = className.toLowerCase();
		this.ammo.set(key, Math.min(max, (this.ammo.get(key) ?? 0) + amount));
	}

	/** Ask to switch; it happens when the current weapon allows it (A_WeaponReady or a switch window). */
	select(className: string): boolean
	{
		const held = this.weapons.get(className.toLowerCase());
		// The weapon that's already out is always fine: picking it again cancels a pending switch.
		if (!held || (held !== this.ready && !this.canSelect(held)))
			return false;
		if (!this.ready)
		{
			this.ready = held;
			this.psprite.y = WEAPON_BOTTOM;
			this.raising(held);
			this.setLabel("Select");
			return true;
		}
		this.pending = held === this.ready ? null : held;
		return true;
	}

	/** Whether select() would take this weapon (one you hold, with ammo unless selectEmpty is on). */
	canSelect(held: HeldWeapon | string): boolean
	{
		const weapon = typeof held === "string" ? this.weapons.get(held.toLowerCase()) : held;
		return weapon !== undefined && (this.selectEmpty || this.hasAnyAmmo(weapon));
	}

	tick(input: WeaponInput): void
	{
		this.previousInput = this.input;
		this.input = input;
		this.tics++;
		this.trackReloadSequence();
		// UZDoom's order (TickPSprites, then CheckWeaponChange and CheckWeaponFire): a state
		// entered by firing or switching keeps its full duration for the next tic.
		this.advance();
		this.checkReady();
	}

	property(name: string, index = 0): Value | undefined
	{
		return this.ready?.info.properties.get(name.toLowerCase())?.[index];
	}

	private checkReady(): void
	{
		const flags = this.readyFlags;
		if (!this.ready)
			return;

		const canSwitch = (flags !== null && !(flags & (WRF.NOSWITCH | WRF.DISABLESWITCH))) || this.switchWindow;
		if (this.pending && canSwitch)
		{
			this.switchWindow = false;
			this.setLabel("Deselect");
			return;
		}
		if (flags === null)
			return;

		// Like RRWM's A_ReloadableWeaponReady: a weapon with a clip takes reload requests (the
		// button, or RM_FULLAUTO's timer) wherever it allows firing, except mid-sequence.
		if (this.ready.clipCapacity > 0 && this.ready.sequence === "none" && this.wantsReload())
		{
			this.startReload();
			return;
		}
		if (this.input.fire && !(flags & WRF.NOPRIMARY) && this.attack(false))
			return;
		if (this.input.altFire && !(flags & WRF.NOSECONDARY) && findState(this.ready.info, "AltFire") !== undefined && this.attack(true))
			return;
		// Right-click falls through to Zoom on weapons without an AltFire.
		const zoomPressed = (this.input.zoom && !this.previousInput.zoom)
			|| (this.input.altFire && !this.previousInput.altFire && findState(this.ready.info, "AltFire") === undefined);
		if (zoomPressed && flags & WRF.ALLOWZOOM && findState(this.ready.info, "Zoom") !== undefined)
			this.setLabel("Zoom");
	}

	private advance(): void
	{
		const sprite = this.psprite;
		if (!sprite.state || sprite.tics === -1)
			return;
		if (sprite.tics > 0)
			sprite.tics--;
		if (sprite.tics === 0)
			this.setState(sprite.state.next);
	}

	// Ammo. UZDoom's rules: AltFire uses Weapon.AmmoType2/AmmoUse2, and no ammo type means free.
	// RRWM's on top: with a clip, Fire shoots from the clip, and so does AltFire if AmmoType2 is the
	// same type. The ammo pool is then the reserve that reloads fill the clip from.

	private ammoKey(alt: boolean, held = this.ready): string | null
	{
		const type = held?.info.properties.get(alt ? "weapon.ammotype2" : "weapon.ammotype")?.[0];
		return type === undefined || type === "" ? null : String(type).toLowerCase();
	}

	private ammoUse(alt: boolean, held = this.ready): number
	{
		return Number(held?.info.properties.get(alt ? "weapon.ammouse2" : "weapon.ammouse")?.[0] ?? 1);
	}

	private usesClip(alt: boolean, held = this.ready): boolean
	{
		if (!held || held.clipCapacity <= 0)
			return false;
		return !alt || (this.ammoKey(true, held) !== null && this.ammoKey(true, held) === this.ammoKey(false, held));
	}

	/** Enough in the ammo pool for one shot of this fire mode, ignoring any clip. */
	hasAmmo(alt: boolean, held = this.ready): boolean
	{
		const key = this.ammoKey(alt, held);
		return key === null || (this.ammo.get(key) ?? 0) >= this.ammoUse(alt, held);
	}

	/** Enough for one shot right now: in the clip if this fire mode uses it, else in the pool. */
	canFire(alt: boolean, held = this.ready): boolean
	{
		return this.usesClip(alt, held) ? held!.clip >= this.ammoUse(alt, held) : this.hasAmmo(alt, held);
	}

	/**
	 * Whether a weapon can shoot now or after a reload, in either fire mode. "Out of ammo" for
	 * selecting and switching means this is false.
	 */
	hasAnyAmmo(held: HeldWeapon): boolean
	{
		const modes = findState(held.info, "AltFire") !== undefined ? [false, true] : [false];
		return modes.some((alt) =>
		{
			if (this.canFire(alt, held))
				return true;
			const key = this.ammoKey(false, held);
			return this.usesClip(alt, held) && key !== null && (this.ammo.get(key) ?? 0) >= 1;
		});
	}

	/**
	 * Doom's P_CheckAmmo switch: lower this weapon and raise the best one with ammo. False when
	 * there isn't one, so the caller can click instead.
	 */
	private switchToBest(): boolean
	{
		const order = (held: HeldWeapon) => Number(held.info.properties.get("weapon.selectionorder")?.[0] ?? Infinity);
		const best = [...this.weapons.values()]
			.filter((held) => held !== this.ready && this.hasAnyAmmo(held))
			.sort((a, b) => order(a) - order(b))[0];
		if (!best)
			return false;
		this.pending = best;
		this.switchWindow = false;
		this.setLabel("Deselect");
		return true;
	}

	useAmmo(alt = this.firingAlt): void
	{
		if (this.usesClip(alt))
		{
			// Like RRWM's WeaponClip.DepleteAmmo: all or nothing.
			const use = this.ammoUse(alt);
			if (this.ready!.clip >= use)
				this.ready!.clip -= use;
			return;
		}
		const key = this.ammoKey(alt);
		if (key !== null)
			this.ammo.set(key, Math.max(0, (this.ammo.get(key) ?? 0) - this.ammoUse(alt)));
	}

	/** Rounds left to reload the ready weapon's clip from; Infinity for weapons without an ammo type. */
	reserve(): number
	{
		const key = this.ammoKey(false);
		return key === null ? Infinity : this.ammo.get(key) ?? 0;
	}

	/**
	 * RRWM's CanReload: the clip has room and there's something to put in it. Unlike RRWM, one
	 * round is enough even when a shot takes more (AmmoUse 2 on a double-barrel), so a gun can
	 * hold an odd number of rounds: one barrel loaded.
	 */
	canReload(): boolean
	{
		const held = this.ready;
		return held !== null && held.clipCapacity > 0 && held.clip < held.clipCapacity && this.reserve() >= 1;
	}

	/** Moves up to `count` rounds from the reserve into the clip. */
	loadClip(count: number): void
	{
		const held = this.ready!;
		const loaded = Math.max(0, Math.min(count, held.clipCapacity - held.clip, this.reserve()));
		held.clip += loaded;
		const key = this.ammoKey(false);
		if (key !== null)
			this.ammo.set(key, (this.ammo.get(key) ?? 0) - loaded);
	}

	/** RRWM's CheckForReloadRequest: the reload button, or RM_FULLAUTO once its timer runs out. */
	private wantsReload(): boolean
	{
		const held = this.ready!;
		if (!this.canReload())
			return false;
		if (this.input.reload)
			return true;
		// RRWM's !CheckClip(): neither fire mode can shoot from what's in the clip.
		const clipEmpty = !(this.usesClip(false) && this.canFire(false)) && !(this.usesClip(true) && this.canFire(true));
		if (held.reloadMode !== RM_FULLAUTO || !clipEmpty)
		{
			held.autoReloadTimer = 0;
			return false;
		}
		if (held.autoReloadTimer >= AUTO_RELOAD_DELAY)
		{
			held.autoReloadTimer = 0;
			return true;
		}
		held.autoReloadTimer++;
		return false;
	}

	private startReload(): void
	{
		// RRWM's PreReload.
		this.refire = 0;
		this.switchWindow = false;
		this.setLabel("Reload");
	}

	/**
	 * Fire or AltFire pressed in Ready. Like RRWM's CheckAmmo: fire if there's enough; otherwise,
	 * on a fresh press, reload (unless RM_MANUAL), switch weapons (autoSwitch, with nothing left
	 * to reload) or dry-fire. Holding the button does none of these, so you can't reload or
	 * click by accident at the end of a burst.
	 */
	private attack(alt: boolean): boolean
	{
		const held = this.ready!;
		if (this.canFire(alt))
		{
			const fromReload = this.leaveReloadSequence();
			this.firingAlt = alt;
			this.lastAttack = "fire";
			this.switchWindow = false;
			if (!fromReload || !this.setLabel(alt ? "AltFireReload" : "FireReload"))
				this.setLabel(alt ? "AltFire" : "Fire");
			return true;
		}
		if (alt ? this.previousInput.altFire : this.previousInput.fire)
			return false;
		if (this.usesClip(alt) && held.reloadMode !== RM_MANUAL && this.canReload())
		{
			this.startReload();
			return true;
		}
		if (this.autoSwitch && !this.hasAnyAmmo(held) && this.switchToBest())
			return true;
		return this.dryFire(alt, ["DryFire"]);
	}

	/**
	 * RRWM's GetNextAttackState: firing (from Ready or A_ReFire) breaks out of a round-by-round
	 * reload. Returns whether there was one, to pick FireReload/AltFireReload if the weapon has them.
	 */
	private leaveReloadSequence(): boolean
	{
		const held = this.ready!;
		const fromReload = held.sequence === "inProgress" || held.sequence === "interruptible" || held.sequence === "interrupted";
		held.sequence = "none";
		return fromReload;
	}

	private dryFire(alt: boolean, labels: string[]): boolean
	{
		for (const label of labels)
		{
			if (this.setLabel(alt ? label.replace(/^Dry/, "DryAlt") : label))
			{
				this.firingAlt = alt;
				this.lastAttack = "dry";
				this.switchWindow = false;
				return true;
			}
		}
		return false;
	}

	/** A_ReFire: loop back into the attack while it's held, into the dry-fire states if it can't shoot. */
	reFire(label: Value | undefined): void
	{
		const alt = this.firingAlt;
		if (this.tapping || !(alt ? this.input.altFire : this.input.fire))
		{
			this.refire = 0;
			return;
		}
		if (this.canFire(alt))
		{
			if (this.ready!.tracksRefire)
				this.refire = Math.min(this.refire + 1, MAX_REFIRE);
			this.lastAttack = "fire";
			// A label goes straight there, as in UZDoom; RRWM's sequence handling is in the default
			// attack state (its GetAtkState), so only that path leaves a reload.
			if (label !== undefined && label !== "")
			{
				this.setLabel(String(label));
				return;
			}
			const fromReload = this.leaveReloadSequence();
			if (fromReload && this.setLabel(alt ? "AltFireReload" : "FireReload"))
				return;
			if (!this.setLabel(alt ? "AltHold" : "Hold"))
				this.setLabel(alt ? "AltFire" : "Fire");
			return;
		}
		this.refire = 0;
		if (this.autoSwitch && !this.hasAnyAmmo(this.ready!) && this.switchToBest())
			return;
		this.dryFire(alt, this.lastAttack === "fire" ? ["DryFireCooldown", "DryHold", "DryFire"] : ["DryHold", "DryFire"]);
	}

	/** A_DryReFire: A_ReFire, but only while dry-firing. */
	dryReFire(): void
	{
		if (this.lastAttack === "dry")
			this.reFire(undefined);
	}

	/** RRWM's ReloadableWeapon.Tick: pressing reload a second time stops a round-by-round reload. */
	private trackReloadSequence(): void
	{
		const held = this.ready;
		if (!held)
			return;
		const button = this.input.reload === true;
		if (held.sequence === "inProgress" && !button)
			held.sequence = "interruptible";
		else if (held.sequence === "interruptible" && button)
			held.sequence = "interrupted";
		else if (held.sequence === "finished" && !button)
			held.sequence = "none";
	}

	/** A_ReloadOneRound: one round in, and the start of a sequence the player can interrupt. */
	reloadOneRound(): void
	{
		this.loadClip(1);
		if (this.ready!.sequence === "none")
			this.ready!.sequence = "inProgress";
	}

	/** A_CheckReloadDone: full, nothing left to load, or interrupted: jump to ReloadDone, else Ready. */
	checkReloadDone(): void
	{
		const held = this.ready!;
		const interrupted = held.sequence === "interrupted";
		if (this.canReload() && !interrupted)
			return;
		held.sequence = interrupted ? "finished" : "none";
		if (!this.setLabel("ReloadDone"))
			this.setLabel("Ready");
	}

	/** RRWM's GetUpState: a weapon coming up starts with a fresh timer and no reload in progress. */
	private raising(held: HeldWeapon): void
	{
		held.autoReloadTimer = 0;
		held.sequence = "none";
	}

	/**
	 * Where a jump action goes: a state label, or DECORATE's number of states forward from the one
	 * that's running (0 doesn't jump; the compiler checks it stays inside the class's states).
	 */
	jumpTo(target: Value | undefined): void
	{
		if (typeof target === "number")
		{
			if (target !== 0 && this.psprite.state)
				this.setState(this.psprite.state.index + target);
			return;
		}
		if (target !== undefined && target !== "")
			this.setLabel(String(target));
	}

	setLabel(label: string, offset = 0): boolean
	{
		if (!this.ready)
			return false;
		const index = findState(this.ready.info, label);
		if (index === undefined)
			return false;
		this.setState(index === STOP ? STOP : index + offset);
		return true;
	}

	setState(index: number): void
	{
		const sprite = this.psprite;
		// A_WeaponReady sets these again if the new frame calls it.
		this.readyFlags = null;
		this.bob = false;
		// Zero-tic chains are normal; an endless one is a bug in the weapon file, not a hang.
		for (let guard = 0; guard < 1000; guard++)
		{
			if (index === STOP || !this.ready)
			{
				sprite.state = null;
				return;
			}

			const state = this.ready.info.states[index]!;
			sprite.state = state;
			this.entered.push({ weapon: this.ready.info, state });
			if (this.entered.length > 256)
				this.entered.splice(0, this.entered.length - 256);
			sprite.tics = typeof state.tics === "number" ? state.tics : Number(evaluate(state.tics, this.evalContext()));
			if (state.sprite !== "####" && state.sprite !== "----")
				sprite.sprite = state.sprite;
			if (state.frame !== "#")
				sprite.frame = state.frame;
			if (state.offset)
			{
				sprite.x = state.offset[0];
				sprite.y = state.offset[1];
			}

			const serial = ++this.stateSerial;
			if (!this.runCalls(state.actions, null, serial))
				return;

			if (sprite.tics !== 0)
				return;
			index = state.next;
		}
		throw new Error(`${this.ready?.info.name}: more than 1000 zero-tic states in a row (an endless 0-tic loop?)`);
	}

	/**
	 * Runs action calls in order, going into the weapon's own action functions. Returns false if one
	 * jumped somewhere (that jump already set up the new state, so the rest don't run), even from
	 * inside a function: our action blocks jump the way DECORATE's single actions do.
	 */
	private runCalls(calls: readonly ActionCall[], locals: ReadonlyMap<string, Value> | null, serial: number): boolean
	{
		for (const call of calls)
		{
			const args = call.args.map((arg) => (arg ? evaluate(arg, this.evalContext(locals)) : undefined));
			const fn = this.ready?.info.functions.get(call.name.toLowerCase());
			if (fn)
			{
				if (!this.runCalls(fn.body, this.bindArgs(fn, args), serial))
					return false;
				continue;
			}
			ACTIONS.get(call.name.toLowerCase())?.(this, args);
			if (this.stateSerial !== serial)
				return false;
		}
		return true;
	}

	/** A function's parameters by lowercase name: what was passed, else the default, as the declared type. */
	private bindArgs(fn: FunctionInfo, args: (Value | undefined)[]): Map<string, Value>
	{
		const locals = new Map<string, Value>();
		fn.params.forEach((param, i) =>
		{
			// An override can want more than the parent's states pass it; what's missing is 0.
			const value = args[i] ?? (param.fallback ? evaluate(param.fallback, this.evalContext(null)) : 0);
			locals.set(param.name.toLowerCase(), param.type === "int" ? Math.trunc(Number(value)) : param.type === "bool" ? Boolean(value) : value);
		});
		return locals;
	}

	private evalContext(locals: ReadonlyMap<string, Value> | null = null)
	{
		return {
			constant: (name: string) => locals?.get(name.toLowerCase()) ?? WEAPON_CONSTANTS.get(name.toUpperCase()),
			call: (name: string, args: Value[]) =>
			{
				switch (name.toLowerCase())
				{
					case "random":
						return this.random.range(Number(args[0]), Number(args[1]));
					// RRWM's, for A_JumpIf(invoker.GetClipAmount() == 0, ...).
					case "getclipamount":
						return this.ready?.clip ?? 0;
					case "getclipcapacity":
						return this.ready?.clipCapacity ?? 0;
					case "countinv":
					{
						const key = String(args[0]).toLowerCase();
						return this.ammo.get(key) ?? (this.weapons.has(key) ? 1 : 0);
					}
				}
				return undefined;
			},
		};
	}

	// Used by actions.

	markReady(flags: number): void
	{
		this.readyFlags = flags;
		this.bob = !(flags & WRF.NOBOB);
		// A full A_WeaponReady means we're back in Ready; WRF_NOFIRE opens a window that stays open until then.
		this.switchWindow = (flags & (WRF.NOPRIMARY | WRF.NOSECONDARY)) === (WRF.NOPRIMARY | WRF.NOSECONDARY);
		if (this.switchWindow)
			this.readyFlags = null;
	}

	raise(speed: number): void
	{
		this.psprite.y -= speed;
		if (this.psprite.y > WEAPON_TOP)
			return;
		this.psprite.y = WEAPON_TOP;
		this.setLabel("Ready");
	}

	lower(speed: number): void
	{
		this.psprite.y += speed;
		if (this.psprite.y < WEAPON_BOTTOM)
			return;
		this.psprite.y = WEAPON_BOTTOM;
		this.zoomFactor = 1;
		this.events.push({ type: "zoom", factor: 1 });
		// Doom's P_BringUpWeapon: with nothing pending (the switch was cancelled by picking this
		// weapon again on the way down), the same weapon comes back up instead of none at all.
		const next = this.pending ?? this.ready;
		this.pending = null;
		this.ready = next;
		this.psprite.x = 0;
		this.psprite.z = this.psprite.pitch = this.psprite.yaw = this.psprite.roll = 0;
		if (!next)
		{
			this.psprite.state = null;
			return;
		}
		this.events.push({ type: "switched", weapon: next.info.name });
		this.raising(next);
		this.setLabel("Select");
	}

	get isFiringAlt(): boolean
	{
		return this.firingAlt;
	}
}

const num = (value: Value | undefined, fallback: number) => (value === undefined ? fallback : Number(value));

/**
 * Weapon.Falloff near, far, fraction: the damage multiplier is 1 up to `near` meters and blends to
 * `fraction` at `far`, staying there beyond. A fraction under 1 is ordinary falloff; over 1 it's
 * reverse falloff, where damage climbs with distance (the AWM).
 */
export function damageScale(weapon: ClassInfo, distance: number): number
{
	const [near, far, fraction] = (weapon.properties.get("weapon.falloff") ?? [1000, 1000, 1]).map(Number) as [number, number, number];
	if (distance <= near)
		return 1;
	if (distance >= far)
		return fraction;
	return 1 + (fraction - 1) * ((distance - near) / (far - near));
}

action("A_WeaponReady", (user, [flags]) => user.markReady(num(flags, 0)));
// RRWM's name for it. Ours already handles reloading, so it's the same thing.
action("A_ReloadableWeaponReady", (user, [flags]) => user.markReady(num(flags, 0)));
action("A_Raise", (user, [speed]) => user.raise(num(speed, user.switchSpeed)));
action("A_Lower", (user, [speed]) => user.lower(num(speed, user.switchSpeed)));

action("A_FireBullets", (user, [spreadH, spreadV, count, damage, _puff, flags, range]) =>
{
	const weapon = user.ready!;
	const flagBits = num(flags, 1);
	const clipBefore = weapon.clip;
	if (flagBits & 1)
		user.useAmmo();
	const rounds = weapon.clipCapacity > 0 && weapon.clip < clipBefore
		? Array.from({ length: clipBefore - weapon.clip }, (_, i) => weapon.clip + i)
		: undefined;

	const zoomSpread = user.zoomFactor > 1 ? num(weapon.info.properties.get("weapon.zoomspread")?.[0], 1) : 1;
	const h = num(spreadH, 0) * zoomSpread;
	const v = num(spreadV, 0) * zoomSpread;
	const bullets: { yaw: number; pitch: number; damage: number }[] = [];
	let n = num(count, 1);
	// Doom multiplies by 1d3, rolled separately for every bullet; our weapons use the number as
	// written unless they ask for Doom's roll.
	const base = num(damage, 5);
	const roll = () => (flagBits & (1 << 16) ? base * user.random.range(1, 3) : base);

	// UZDoom rule: a single bullet is dead accurate on the first shot of a burst (refire == 0);
	// -1 means one bullet that always gets spread.
	if ((n === 1 && user.refire === 0) || n === 0)
		bullets.push({ yaw: 0, pitch: 0, damage: roll() });
	else
	{
		if (n === -1)
			n = 1;
		for (let i = 0; i < n; i++)
			bullets.push({ yaw: (user.random.signed() * h) / 255, pitch: (user.random.signed() * v) / 255, damage: roll() });
	}

	// UZDoom's 7th argument, else the weapon's Weapon.Range, else UZDoom's PLAYERMISSILERANGE.
	const units = num(range, num(weapon.info.properties.get("weapon.range")?.[0], MISSILE_RANGE));
	user.events.push({ type: "hitscan", weapon: weapon.info.name, bullets, alt: user.isFiringAlt, range: units / UNITS_PER_METER });
	if (!(flagBits & 16))
		user.events.push({ type: "flash", weapon: weapon.info.name, rounds });
});

action("A_CustomPunch", (user, [damage, _noRandom, _flags, _puff, range]) =>
{
	user.events.push({ type: "melee", weapon: user.ready!.info.name, damage: num(damage, 10), range: num(range, 64) });
});
action("A_Punch", (user) => user.events.push({ type: "melee", weapon: user.ready!.info.name, damage: 10, range: 64 }));

action("A_ReFire", (user, [label]) => user.reFire(label));
action("A_DryReFire", (user) => user.dryReFire());
action("A_ClearReFire", (user) => { user.refire = 0; });

action("A_GunFlash", (user) => user.events.push({ type: "flash", weapon: user.ready!.info.name }));

action("A_ZoomFactor", (user, [factor]) =>
{
	user.zoomFactor = num(factor, 1);
	user.events.push({ type: "zoom", factor: user.zoomFactor });
});
action("A_ZoomToggle", (user, [factor]) =>
{
	const target = num(factor, num(user.property("weapon.zoomfactor"), 2));
	user.zoomFactor = user.zoomFactor > 1 ? 1 : target;
	user.events.push({ type: "zoom", factor: user.zoomFactor });
});

// RRWM's reload actions. Reload states are entered by the reload button, by pressing fire on a
// clip that can't fire, by RM_FULLAUTO's timer, or by the weapon itself (Goto Reload).
action("A_ReloadFullClip", (user) => user.loadClip(user.ready!.clipCapacity));
action("A_ReloadOneRound", (user) => user.reloadOneRound());
action("A_CheckReloadDone", (user) => user.checkReloadDone());

action("A_JumpIf", (user, [condition, label]) =>
{
	if (condition)
		user.jumpTo(label);
});
// UZDoom's: jump if this fire mode can't shoot, counting both the clip and the reserve.
action("A_JumpIfNoAmmo", (user, [label]) =>
{
	const alt = user.isFiringAlt;
	if (!user.canFire(alt) && !user.hasAmmo(alt))
		user.jumpTo(label);
});

action("A_Jump", (user, [chance, ...labels]) =>
{
	if (labels.length > 0 && user.random.byte() < num(chance, 0))
		user.jumpTo(labels[user.random.byte() % labels.length]);
});

// ZScript's ResolveState: the label looked up in the weapon that's running, not the class the
// state was written in, so a base class's states can jump to a child's Ready. Used as a state's
// action it jumps, as in ZScript (the state it returns is where the frame goes); null doesn't.
action("ResolveState", (user, [label]) =>
{
	if (label !== undefined && label !== "" && label !== 0)
		user.setLabel(String(label));
});

const WOF = { KEEPX: 1, KEEPY: 2, ADD: 4, RELATIVE: 16 };

/** Whether an Overlay action's layer is the weapon: PSP_WEAPON, or 0 for the layer calling it (ours is always the weapon). */
const isWeaponLayer = (layer: Value | undefined) => layer === undefined || Number(layer) === 0 || Number(layer) === 1;

// UZDoom's A_OverlayOffset, which A_WeaponOffset is for PSP_WEAPON. WOF_RELATIVE turns the offset
// with the weapon's A_OverlayRotate angle, using UZDoom's formula.
function overlayOffset(user: WeaponUser, x: number, y: number, flags: number): void
{
	if (flags & WOF.KEEPX && flags & WOF.KEEPY)
		return;
	const sprite = user.psprite;
	if (flags & WOF.RELATIVE)
	{
		const angle = sprite.roll * (Math.PI / 180);
		[x, y] = [x * Math.cos(angle) + y * Math.sin(angle), x * Math.sin(angle) - y * Math.cos(angle)];
	}
	if (!(flags & WOF.KEEPX))
		sprite.x = (flags & WOF.ADD ? sprite.x : 0) + x;
	if (!(flags & WOF.KEEPY))
		sprite.y = (flags & WOF.ADD ? sprite.y : 0) + y;
}

action("A_WeaponOffset", (user, [x, y, flags]) => overlayOffset(user, num(x, 0), num(y, 32), num(flags, 0)));
action("A_OverlayOffset", (user, [layer, x, y, flags]) =>
{
	if (isWeaponLayer(layer))
		overlayOffset(user, num(x, 0), num(y, 32), num(flags, 0));
});
// UZDoom's: turns the weapon in the screen's plane, positive counter-clockwise. On a 3D viewmodel
// that's its roll.
action("A_OverlayRotate", (user, [layer, degrees, flags]) =>
{
	if (isWeaponLayer(layer))
		user.psprite.roll = (num(flags, 0) & WOF.ADD ? user.psprite.roll : 0) + num(degrees, 0);
});
/**
 * Not UZDoom's, for 3D viewmodels: sets the whole pose. x and y are A_WeaponOffset's, z moves the
 * gun forward (negative is toward the camera), pitch tips the muzzle up, yaw turns it left, and
 * roll is A_OverlayRotate's. Omitted values reset to rest (0, 32, 0, no rotation). With WOF_ADD
 * the values add to the current pose and omitted ones stay unchanged.
 */
action("A_WeaponPose", (user, [x, y, z, pitch, yaw, roll, flags]) =>
{
	const sprite = user.psprite;
	if (num(flags, 0) & WOF.ADD)
	{
		sprite.x += num(x, 0);
		sprite.y += num(y, 0);
		sprite.z += num(z, 0);
		sprite.pitch += num(pitch, 0);
		sprite.yaw += num(yaw, 0);
		sprite.roll += num(roll, 0);
		return;
	}
	sprite.x = num(x, 0);
	sprite.y = num(y, WEAPON_TOP);
	sprite.z = num(z, 0);
	sprite.pitch = num(pitch, 0);
	sprite.yaw = num(yaw, 0);
	sprite.roll = num(roll, 0);
});
action("A_SetSprite", (user, [name]) => { user.psprite.sprite = String(name); });

// UZDoom's defaults: CHAN_BODY, full volume, ATTN_NORM, and pitch 0 meaning "as defined".
action("A_StartSound", (user, [name, channel, flags, volume, attenuation, pitch]) =>
{
	user.events.push({ type: "sound", name: String(name ?? ""), channel: num(channel, 4), flags: num(flags, 0), volume: num(volume, 1), attenuation: num(attenuation, 1), pitch: num(pitch, 0) || 1 });
});
// The older one: (sound, channel, volume, looping, attenuation, local, pitch). Looping isn't supported.
action("A_PlaySound", (user, [name, channel, volume, _looping, attenuation, _local, pitch]) =>
{
	user.events.push({ type: "sound", name: String(name ?? ""), channel: num(channel, 4), flags: 0, volume: num(volume, 1), attenuation: num(attenuation, 1), pitch: num(pitch, 0) || 1 });
});

// Accepted so UZDoom habits don't spam warnings; they have nothing to do in our game (yet).
for (const name of ["A_Light0", "A_Light1", "A_Light2", "A_SetCrosshair", "A_AlertMonsters", "A_Recoil", "A_CheckReload"])
	action(name, () => {});

{
	const signatures = new Map(Object.entries(SIGNATURES).map(([name, signature]) => [name.toLowerCase(), signature]));
	for (const [name] of signatures)
	{
		if (!ACTIONS.has(name))
			throw new Error(`SIGNATURES names '${name}', which isn't an action`);
	}
	for (const name of ACTIONS.keys())
		(KNOWN_WEAPON_ACTIONS as Map<string, ActionSignature | null>).set(name, signatures.get(name) ?? null);
}
