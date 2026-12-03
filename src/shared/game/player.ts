// One player's simulation: movement plus weapons, stepped one input at a time. The server runs it
// for everyone; each client runs it for itself to predict, so both must take exactly the same steps.
import { ClassInfo } from "../defs/compile";
import { NetInput, PredictedState, RoomRules } from "../net/protocol";
import { moveParams, MoveParams, PlayerMover } from "../sim/movement";
import { World } from "../world/world";
import { SimRandom } from "../sim/random";
import { WEAPON_BOTTOM, WeaponEvent, WeaponUser } from "../sim/weapons";
import { GameData } from "./gamedata";
import { choosePrimary, giveWithAmmo, loadoutPrimaries } from "./loadout";
import { weaponSlots, WeaponSlots } from "./slots";

/** UZDoom's default Player.MaxHealth. */
const DEFAULT_MAX_HEALTH = 100;

export class PlayerSim
{
	readonly mover: PlayerMover;
	readonly weapon: WeaponUser;
	readonly moveParams: MoveParams[];
	alive = true;
	moveClass = 0;
	/**
	 * The fire or jump press that respawned you would otherwise also shoot, or jump as soon as you
	 * appear (hold-to-hop jumps on any held jump). Like UZDoom, each is ignored until let go.
	 */
	heldFromSpawn = { fire: false, jump: false };
	yaw = 0;
	pitch = 0;

	constructor(private readonly game: GameData, rules: RoomRules, seed: number)
	{
		this.moveParams = game.playerClasses.map(moveParams);
		this.mover = new PlayerMover(this.moveParams[0]!);
		this.weapon = new WeaponUser(new SimRandom(seed), game.classes);
		this.weapon.selectEmpty = rules.selectEmpty;
		this.weapon.autoSwitch = rules.autoSwitch;
	}

	get params(): MoveParams
	{
		return this.mover.params;
	}

	/** Player.MaxHealth of the class you're playing: what you spawn with and what health items fill to. */
	get maxHealth(): number
	{
		const value = Number(this.game.playerClasses[this.moveClass]?.properties.get("player.maxhealth")?.[0] ?? DEFAULT_MAX_HEALTH);
		return Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_HEALTH;
	}

	private readonly slotCache = new Map<number, WeaponSlots>();
	private readonly primaryCache = new Map<number, ClassInfo[]>();

	/** The guns the player class you're playing offers as a primary (see loadout.ts). */
	get primaries(): ClassInfo[]
	{
		let primaries = this.primaryCache.get(this.moveClass);
		if (!primaries)
		{
			const player = this.game.playerClasses[this.moveClass] ?? this.game.playerClasses[0];
			primaries = player ? loadoutPrimaries(this.game, player) : [];
			this.primaryCache.set(this.moveClass, primaries);
		}
		return primaries;
	}

	/** The weapon slots of the player class you're playing (Player.WeaponSlot can differ per class). */
	get slots(): WeaponSlots
	{
		let slots = this.slotCache.get(this.moveClass);
		if (!slots)
		{
			slots = weaponSlots(this.game.classes, this.game.playerClasses[this.moveClass] ?? this.game.playerClasses[0]!);
			this.slotCache.set(this.moveClass, slots);
		}
		return slots;
	}

	/**
	 * A fresh life: your player class's start items plus the primary you picked (or its first, see
	 * loadout.ts), standing still at the spot. You hold the primary; with none, the gun you had out
	 * if you still have it, otherwise the first start weapon that has ammo.
	 */
	spawn(x: number, y: number, z: number, yaw: number, primary: string | null = null): void
	{
		const previous = this.weapon.ready?.info.name;
		this.weapon.load({
			weapons: [], ammo: [], ready: null, pending: null,
			psprite: { state: null, tics: 0, sprite: "TNT1", frame: "A", x: 0, y: WEAPON_BOTTOM, z: 0, pitch: 0, yaw: 0, roll: 0 },
			refire: 0, zoomFactor: 1, bob: false, tics: this.weapon.tics, random: this.weapon.random.state,
			readyFlags: null, switchWindow: false, firingAlt: false, lastAttack: null,
			input: { fire: false, altFire: false, zoom: false, reload: false },
			previousInput: { fire: false, altFire: false, zoom: false, reload: false },
		});
		// Like UZDoom, a weapon comes with a full clip but no ammo: that's what the ammo lines are for.
		const weapons: string[] = [];
		for (const item of this.game.playerClasses[this.moveClass]?.startItems ?? [])
		{
			const info = this.game.classes.get(item.name.toLowerCase());
			if (info?.root === "weapon")
				weapons.push(this.weapon.give(info.name).info.name);
			else if (info?.root === "ammo")
				this.weapon.giveAmmo(info.name, item.amount);
		}
		const chosen = choosePrimary(this.primaries, primary);
		if (chosen)
			giveWithAmmo(this.weapon, chosen);
		const ready = chosen && this.weapon.canSelect(chosen.name) ? chosen.name
			: previous && this.weapon.weapons.has(previous.toLowerCase()) ? previous
			: weapons.find((name) => this.weapon.canSelect(name)) ?? weapons[0];
		if (ready)
			this.weapon.select(ready);
		this.mover.load({ position: { x, y, z }, velocity: { x: 0, y: 0, z: 0 }, onGround: true, jumpLatched: false, lastWish: false });
		this.yaw = yaw;
		this.pitch = 0;
		this.alive = true;
		// Both, whichever respawned you: one that isn't held clears on the first tic.
		this.heldFromSpawn = { fire: true, jump: true };
	}

	/** Before your first life: standing at a spawn spot, with no body and nothing in hand. */
	standBy(x: number, y: number, z: number, yaw: number): void
	{
		this.mover.load({ position: { x, y, z }, velocity: { x: 0, y: 0, z: 0 }, onGround: true, jumpLatched: false, lastWish: false });
		this.yaw = yaw;
		this.pitch = 0;
		this.alive = false;
	}

	/** One tic. Returns what the weapons did (shots, sounds); the caller decides what they hit. */
	step(input: NetInput, world: World): WeaponEvent[]
	{
		this.yaw = input.yaw;
		this.pitch = input.pitch;
		// The dead still fall and slide to a stop, as Doom's corpses do; they just can't do anything.
		if (!this.alive)
		{
			this.mover.tick({ forward: 0, side: 0, jump: false, yaw: input.yaw }, world);
			return [];
		}
		if (input.moveClass !== this.moveClass && this.moveParams[input.moveClass])
		{
			this.moveClass = input.moveClass;
			this.mover.params = this.moveParams[input.moveClass]!;
		}
		if (input.select)
			this.weapon.select(input.select);
		this.heldFromSpawn = { fire: this.heldFromSpawn.fire && input.fire, jump: this.heldFromSpawn.jump && input.jump };
		const jump = input.jump && !this.heldFromSpawn.jump;
		const fire = input.fire && !this.heldFromSpawn.fire;
		this.mover.tick({ forward: input.forward, side: input.side, jump, yaw: input.yaw }, world);
		this.weapon.tick({ fire, altFire: input.alt, zoom: input.zoom, reload: input.reload });
		return this.weapon.events.splice(0);
	}

	/** Where shots come from: the eye. */
	eye(): [number, number, number]
	{
		const p = this.mover.position;
		return [p.x, p.y + this.params.viewHeight, p.z];
	}

	save(): PredictedState
	{
		return { alive: this.alive, moveClass: this.moveClass, heldFromSpawn: { ...this.heldFromSpawn }, mover: this.mover.save(), weapon: this.weapon.save() };
	}

	load(state: PredictedState): void
	{
		this.alive = state.alive;
		this.moveClass = state.moveClass;
		this.heldFromSpawn = { ...state.heldFromSpawn };
		this.mover.params = this.moveParams[state.moveClass] ?? this.moveParams[0]!;
		this.mover.load(state.mover);
		this.weapon.load(state.weapon);
	}
}

/**
 * Whether two predicted states differ enough to correct. Weapons must match exactly; movement gets
 * a hair of slack, because browsers don't all compute Math.sin to the last bit.
 */
export function predictionMatches(a: PredictedState, b: PredictedState): boolean
{
	if (a.alive !== b.alive || a.moveClass !== b.moveClass || a.mover.onGround !== b.mover.onGround
		|| a.mover.jumpLatched !== b.mover.jumpLatched
		|| a.heldFromSpawn.fire !== b.heldFromSpawn.fire || a.heldFromSpawn.jump !== b.heldFromSpawn.jump)
		return false;
	const close = (u: { x: number; y: number; z: number }, v: { x: number; y: number; z: number }, slack: number) =>
		Math.abs(u.x - v.x) <= slack && Math.abs(u.y - v.y) <= slack && Math.abs(u.z - v.z) <= slack;
	if (!close(a.mover.position, b.mover.position, 1e-3) || !close(a.mover.velocity, b.mover.velocity, 1e-2))
		return false;
	return JSON.stringify(a.weapon) === JSON.stringify(b.weapon);
}

/**
 * A checksum of what predictionMatches compares, with positions to the millimeter and velocities
 * to the centimeter per second. The client sends it with each input; the server sends its own
 * state back only when its checksum differs. Two states a hair apart can still land on either
 * side of a rounding step; then the state is sent anyway, and predictionMatches decides.
 */
export function predictionHash(state: PredictedState): number
{
	const { mover } = state;
	const v = (u: { x: number; y: number; z: number }, scale: number) => `${Math.round(u.x * scale)},${Math.round(u.y * scale)},${Math.round(u.z * scale)}`;
	const text = `${state.alive}|${state.moveClass}|${state.heldFromSpawn.fire}|${state.heldFromSpawn.jump}|${mover.onGround}|${mover.jumpLatched}|`
		+ `${v(mover.position, 1000)}|${v(mover.velocity, 100)}|${JSON.stringify(state.weapon)}`;
	// FNV-1a, 32 bits.
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++)
	{
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

/**
 * Inputs come from the network: clamp them, so a broken or hostile client can't do the impossible.
 * The client runs its own inputs through this too, so its prediction steps with the same values.
 */
export function sanitizeInput(input: NetInput): NetInput
{
	const clamp = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0);
	return {
		seq: input.seq,
		forward: clamp(input.forward, -1, 1),
		side: clamp(input.side, -1, 1),
		jump: input.jump === true,
		yaw: clamp(input.yaw, -1e6, 1e6),
		pitch: clamp(input.pitch, -1.5, 1.5),
		fire: input.fire === true,
		alt: input.alt === true,
		zoom: input.zoom === true,
		reload: input.reload === true,
		select: typeof input.select === "string" ? input.select : undefined,
		moveClass: Number.isInteger(input.moveClass) ? input.moveClass : 0,
		viewTick: clamp(input.viewTick, 0, Number.MAX_SAFE_INTEGER),
	};
}
