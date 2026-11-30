// The first-person weapon state machine, shared by client prediction and the server.
// It follows GZDoom's psprite rules closely (A_WeaponReady sets what's allowed, the next tic
// acts on it; A_Raise/A_Lower move the weapon between WEAPONBOTTOM and WEAPONTOP), plus our
// additions: a switch window that stays open until Ready, chambering, and zoom spread.
import { ClassInfo, CompiledState, STOP, findState, isDescendant } from "../defs/compile";
import { Value, evaluate } from "../defs/expr";
import { SimRandom } from "./random";

export const TICRATE = 35;
export const WEAPON_TOP = 32;
export const WEAPON_BOTTOM = 128;
/** Slick'n Smooth's MWS_switchspeed default; Doom's is 6. Units per tic, 96 units top to bottom. */
export const DEFAULT_SWITCH_SPEED = 12;
/** Doom's MISSILERANGE: how far a bullet goes before it simply stops existing. Map units (32 per meter). */
export const MISSILE_RANGE = 32 * 64;
const UNITS_PER_METER = 32;

// Same values as GZDoom so pasted code keeps working.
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
	["ZOOM_INSTANT", 1],
	["ZOOM_NOSCALETURNING", 2],
	["CHAN_AUTO", 0],
	["CHAN_WEAPON", 1],
	["CHAN_VOICE", 2],
	["CHAN_ITEM", 3],
	["CHAN_BODY", 4],
]);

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
}

export type WeaponEvent =
	| { type: "hitscan"; weapon: string; bullets: { yaw: number; pitch: number; damage: number }[]; alt: boolean; /** meters */ range: number }
	| { type: "melee"; weapon: string; damage: number; range: number }
	| { type: "flash"; weapon: string }
	| { type: "sound"; name: string }
	| { type: "zoom"; factor: number }
	| { type: "switched"; weapon: string };

/** refire only matters for "the first shot is exact"; it stops here instead of growing forever. */
const MAX_REFIRE = 255;

/** A weapon in someone's inventory, with the state that has to survive being holstered. */
export class HeldWeapon
{
	/** Rounds sitting in the gun: barrels loaded, a round in the chamber. Up to Weapon.Chambers. */
	loaded: number;
	readonly chambers: number;
	/** Only weapons that fire single bullets (A_FireBullets with count 1) use the refire count. */
	readonly tracksRefire: boolean;

	constructor(readonly info: ClassInfo)
	{
		this.chambers = Math.max(1, Number(info.properties.get("weapon.chambers")?.[0] ?? 1));
		this.loaded = this.chambers;
		this.tracksRefire = info.states.some((state) => state.actions.some((action) =>
		{
			if (action.name.toLowerCase() !== "a_firebullets")
				return false;
			const count = action.args[2];
			return !count || (count.kind === "number" && count.value === 1);
		}));
	}

	/** Fired and not yet cycled or reloaded; survives being holstered, so switching can't skip it. */
	get unchambered(): boolean
	{
		return this.loaded <= 0;
	}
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
	/** Our addition for 3D viewmodels: degrees, set by A_WeaponRotate. */
	pitch: number;
	yaw: number;
	roll: number;
}

type ActionFn = (user: WeaponUser, args: Value[]) => void;

const ACTIONS = new Map<string, ActionFn>();

function action(name: string, fn: ActionFn): void
{
	ACTIONS.set(name.toLowerCase(), fn);
}

export const KNOWN_WEAPON_ACTIONS: ReadonlySet<string> = new Set<string>();

export class WeaponUser
{
	readonly weapons = new Map<string, HeldWeapon>();
	readonly ammo = new Map<string, number>();
	readonly events: WeaponEvent[] = [];

	ready: HeldWeapon | null = null;
	pending: HeldWeapon | null = null;
	readonly psprite: PSprite = { state: null, tics: 0, sprite: "TNT1", frame: "A", x: 0, y: WEAPON_BOTTOM, pitch: 0, yaw: 0, roll: 0 };

	refire = 0;
	zoomFactor = 1;
	/** True only on tics where A_WeaponReady ran without WRF_NOBOB, like GZDoom: no bobbing while firing. */
	bob = false;
	/** Tics simulated so far; the client uses it to time model animations exactly. */
	tics = 0;
	/**
	 * Every state entered since the client last looked, including ones that last 0 tics or get
	 * jumped out of in the same tic (A_ReFire looping back to Fire). Animation needs all of them.
	 */
	readonly entered: { weapon: ClassInfo; state: CompiledState }[] = [];
	switchSpeed = DEFAULT_SWITCH_SPEED;

	/** What A_WeaponReady allowed during the last tic; acted on at the start of the next one. */
	private readyFlags: number | null = null;
	private switchWindow = false;
	private firingAlt = false;
	private input: WeaponInput = { fire: false, altFire: false, zoom: false };
	private previousInput: WeaponInput = { fire: false, altFire: false, zoom: false };
	private stateSerial = 0;

	constructor(readonly random: SimRandom, private readonly classes: ReadonlyMap<string, ClassInfo>)
	{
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
	select(className: string): void
	{
		const held = this.weapons.get(className.toLowerCase());
		if (!held)
			return;
		if (!this.ready)
		{
			this.ready = held;
			this.psprite.y = WEAPON_BOTTOM;
			this.setLabel("Select");
			return;
		}
		this.pending = held === this.ready ? null : held;
	}

	tick(input: WeaponInput): void
	{
		this.previousInput = this.input;
		this.input = input;
		this.tics++;
		this.bob = false;
		this.checkReady();
		this.advance();
	}

	property(name: string, index = 0): Value | undefined
	{
		return this.ready?.info.properties.get(name.toLowerCase())?.[index];
	}

	private checkReady(): void
	{
		const flags = this.readyFlags;
		this.readyFlags = null;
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

		if (this.input.fire && !(flags & WRF.NOPRIMARY) && this.hasAmmo(false))
		{
			this.firingAlt = false;
			this.switchWindow = false;
			this.setLabel("Fire");
			return;
		}
		if (this.input.altFire && !(flags & WRF.NOSECONDARY) && findState(this.ready.info, "AltFire") !== undefined && this.hasAmmo(true))
		{
			this.firingAlt = true;
			this.switchWindow = false;
			this.setLabel("AltFire");
			return;
		}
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

	hasAmmo(alt: boolean): boolean
	{
		const type = this.property(alt ? "weapon.ammotype2" : "weapon.ammotype");
		if (type === undefined || type === "")
			return true;
		const use = Number(this.property(alt ? "weapon.ammouse2" : "weapon.ammouse") ?? 1);
		return (this.ammo.get(String(type).toLowerCase()) ?? 0) >= use;
	}

	useAmmo(alt = this.firingAlt): void
	{
		const type = this.property(alt ? "weapon.ammotype2" : "weapon.ammotype");
		if (type === undefined || type === "")
			return;
		const key = String(type).toLowerCase();
		const use = Number(this.property(alt ? "weapon.ammouse2" : "weapon.ammouse") ?? 1);
		this.ammo.set(key, Math.max(0, (this.ammo.get(key) ?? 0) - use));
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
			for (const call of state.actions)
			{
				const fn = ACTIONS.get(call.name.toLowerCase());
				if (fn)
					fn(this, call.args.map((arg) => evaluate(arg, this.evalContext())));
				// The action jumped somewhere; that jump already set up the new state.
				if (this.stateSerial !== serial)
					return;
			}

			if (sprite.tics !== 0)
				return;
			index = state.next;
		}
		throw new Error(`${this.ready?.info.name}: more than 1000 zero-tic states in a row (an endless 0-tic loop?)`);
	}

	private evalContext()
	{
		return {
			constant: (name: string) => WEAPON_CONSTANTS.get(name.toUpperCase()),
			call: (name: string, args: Value[]) =>
			{
				if (name.toLowerCase() === "random")
					return this.random.range(Number(args[0]), Number(args[1]));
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
		const next = this.pending;
		this.pending = null;
		this.ready = next;
		this.psprite.x = 0;
		this.psprite.pitch = this.psprite.yaw = this.psprite.roll = 0;
		if (!next)
		{
			this.psprite.state = null;
			return;
		}
		this.events.push({ type: "switched", weapon: next.info.name });
		this.setLabel("Select");
	}

	refireHeld(): boolean
	{
		return (this.firingAlt ? this.input.altFire : this.input.fire) && this.hasAmmo(this.firingAlt);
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
action("A_Raise", (user, [speed]) => user.raise(num(speed, user.switchSpeed)));
action("A_Lower", (user, [speed]) => user.lower(num(speed, user.switchSpeed)));

action("A_FireBullets", (user, [spreadH, spreadV, count, damage, _puff, flags, range]) =>
{
	const weapon = user.ready!;
	const flagBits = num(flags, 1);
	if (flagBits & 1)
		user.useAmmo();

	const zoomSpread = user.zoomFactor > 1 ? num(weapon.info.properties.get("weapon.zoomspread")?.[0], 1) : 1;
	const h = num(spreadH, 0) * zoomSpread;
	const v = num(spreadV, 0) * zoomSpread;
	const bullets: { yaw: number; pitch: number; damage: number }[] = [];
	let n = num(count, 1);
	// Doom multiplies by 1d3, rolled separately for every bullet; our weapons use the number as
	// written unless they ask for Doom's roll.
	const base = num(damage, 5);
	const roll = () => (flagBits & (1 << 16) ? base * user.random.range(1, 3) : base);

	// GZDoom rule: a single bullet is dead accurate on the first shot of a burst (refire == 0);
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

	// GZDoom's 7th argument, else the weapon's Weapon.Range, else Doom's MISSILERANGE.
	const units = num(range, num(weapon.info.properties.get("weapon.range")?.[0], MISSILE_RANGE));
	user.events.push({ type: "hitscan", weapon: weapon.info.name, bullets, alt: user.isFiringAlt, range: units / UNITS_PER_METER });
	if (!(flagBits & 16))
		user.events.push({ type: "flash", weapon: weapon.info.name });
});

action("A_CustomPunch", (user, [damage, _noRandom, _flags, _puff, range]) =>
{
	user.events.push({ type: "melee", weapon: user.ready!.info.name, damage: num(damage, 10), range: num(range, 64) });
});
action("A_Punch", (user) => user.events.push({ type: "melee", weapon: user.ready!.info.name, damage: 10, range: 64 }));

action("A_ReFire", (user, [label]) =>
{
	if (user.refireHeld())
	{
		if (user.ready!.tracksRefire)
			user.refire = Math.min(user.refire + 1, MAX_REFIRE);
		const alt = user.isFiringAlt;
		if (label !== undefined && label !== "")
			user.setLabel(String(label));
		else if (!user.setLabel(alt ? "AltHold" : "Hold"))
			user.setLabel(alt ? "AltFire" : "Fire");
	}
	else
		user.refire = 0;
});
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

// Chambers: A_Unchamber/A_Chamber empty or fill them for free (a bolt cycling a round that was
// already paid for when fired); A_Load fills them from the ammo pool (shells into barrels).
action("A_Unchamber", (user, [count]) =>
{
	const held = user.ready!;
	held.loaded = Math.max(0, held.loaded - num(count, held.chambers));
});
action("A_Chamber", (user, [count]) =>
{
	const held = user.ready!;
	held.loaded = Math.min(held.chambers, held.loaded + num(count, held.chambers));
});
action("A_Load", (user, [count]) =>
{
	const held = user.ready!;
	const type = user.property("weapon.ammotype");
	const wanted = Math.min(held.chambers - held.loaded, num(count, held.chambers));
	if (type === undefined || type === "")
	{
		held.loaded += wanted;
		return;
	}
	const key = String(type).toLowerCase();
	const taken = Math.min(wanted, user.ammo.get(key) ?? 0);
	user.ammo.set(key, (user.ammo.get(key) ?? 0) - taken);
	held.loaded += taken;
});
action("A_JumpIfChambered", (user, [count, label]) =>
{
	if (user.ready!.loaded >= num(count, 1))
		user.setLabel(String(label));
});
action("A_JumpIfNoAmmo", (user, [label]) =>
{
	const type = user.property("weapon.ammotype");
	if (type === undefined || type === "")
		return;
	const needed = Math.max(1, num(user.property(user.isFiringAlt ? "weapon.ammouse2" : "weapon.ammouse"), 1));
	if ((user.ammo.get(String(type).toLowerCase()) ?? 0) < needed)
		user.setLabel(String(label));
});
action("A_JumpIfUnchambered", (user, [label]) =>
{
	if (user.ready!.unchambered)
		user.setLabel(String(label));
});

action("A_Jump", (user, [chance, ...labels]) =>
{
	if (labels.length > 0 && user.random.byte() < num(chance, 0))
		user.setLabel(String(labels[user.random.byte() % labels.length]));
});

action("A_WeaponOffset", (user, [x, y, flags]) =>
{
	const f = num(flags, 0);
	const sprite = user.psprite;
	if (!(f & 1))
		sprite.x = (f & 4 ? sprite.x : 0) + num(x, 0);
	if (!(f & 2))
		sprite.y = (f & 4 ? sprite.y : 0) + num(y, 32);
});
action("A_WeaponRotate", (user, [pitch, yaw, roll]) =>
{
	user.psprite.pitch = num(pitch, 0);
	user.psprite.yaw = num(yaw, 0);
	user.psprite.roll = num(roll, 0);
});
action("A_SetSprite", (user, [name]) => { user.psprite.sprite = String(name); });

const sound: ActionFn = (user, [name]) => user.events.push({ type: "sound", name: String(name ?? "") });
action("A_StartSound", sound);
action("A_PlaySound", sound);

// Accepted so GZDoom habits don't spam warnings; they have nothing to do in our game (yet).
for (const name of ["A_Light0", "A_Light1", "A_Light2", "A_SetCrosshair", "A_AlertMonsters", "A_Recoil", "A_CheckReload"])
	action(name, () => {});

for (const name of ACTIONS.keys())
	(KNOWN_WEAPON_ACTIONS as Set<string>).add(name);
