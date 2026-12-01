// One player's simulation: movement plus weapons, stepped one input at a time. The server runs it
// for everyone; each client runs it for itself to predict, so both must take exactly the same steps.
import { ClassInfo } from "../defs/compile";
import { NetInput, PredictedState, RoomRules } from "../net/protocol";
import { moveParams, MoveParams, PlayerMover } from "../sim/movement";
import { World } from "../world/world";
import { SimRandom } from "../sim/random";
import { WEAPON_BOTTOM, WeaponEvent, WeaponUser } from "../sim/weapons";

/** What everyone spawns with until there are pickups: every gun, the first one out. */
export const LOADOUT = ["SS_1911", "SS_AKM", "SS_IZH43", "SS_MP40", "SS_FAMAS", "SS_SKS", "SS_AWM"];
export const MAX_HEALTH = 100;

/** The movement everyone starts with. */
export const DEFAULT_PLAYER_CLASS = "SS_PlayerHybrid";

/** Every PlayerPawn class in the definitions, the default first. */
export function playerClasses(classes: ReadonlyMap<string, ClassInfo>): ClassInfo[]
{
	const players = [...classes.values()].filter((info) => info.root === "playerpawn" && info.name !== "PlayerPawn");
	const isDefault = (info: ClassInfo) => info.name === DEFAULT_PLAYER_CLASS;
	return players.sort((a, b) => (isDefault(a) ? -1 : isDefault(b) ? 1 : 0));
}

export class PlayerSim
{
	readonly mover: PlayerMover;
	readonly weapon: WeaponUser;
	readonly moveParams: MoveParams[];
	alive = true;
	moveClass = 0;
	/**
	 * The fire or jump press that respawned you would otherwise also shoot, or jump as soon as you
	 * appear (hold-to-hop jumps on any held jump). Like GZDoom, each is ignored until let go.
	 */
	heldFromSpawn = { fire: false, jump: false };
	yaw = 0;
	pitch = 0;

	constructor(private readonly classes: ReadonlyMap<string, ClassInfo>, rules: RoomRules, seed: number)
	{
		this.moveParams = playerClasses(classes).map(moveParams);
		this.mover = new PlayerMover(this.moveParams[0]!);
		this.weapon = new WeaponUser(new SimRandom(seed), classes);
		this.weapon.selectEmpty = rules.selectEmpty;
		this.weapon.autoSwitch = rules.autoSwitch;
	}

	get params(): MoveParams
	{
		return this.mover.params;
	}

	/** A fresh life: full loadout, standing still at the spot. Keeps the gun you had out if you still have it. */
	spawn(x: number, y: number, z: number, yaw: number): void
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
		for (const name of LOADOUT)
		{
			if (!this.classes.has(name.toLowerCase()))
				continue;
			const held = this.weapon.give(name);
			const ammo = held.info.properties.get("weapon.ammotype")?.[0];
			if (ammo)
				// As much as it holds (MaxAmount). A finite ask, because Infinity doesn't survive JSON.
				this.weapon.giveAmmo(String(ammo), 9999);
		}
		this.weapon.select(previous && this.weapon.weapons.has(previous.toLowerCase()) ? previous : LOADOUT[0]!);
		this.mover.load({ position: { x, y, z }, velocity: { x: 0, y: 0, z: 0 }, onGround: true, jumpLatched: false, lastWish: false });
		this.yaw = yaw;
		this.pitch = 0;
		this.alive = true;
		// Both, whichever respawned you: one that isn't held clears on the first tic.
		this.heldFromSpawn = { fire: true, jump: true };
	}

	/** One tic. Returns what the weapons did (shots, sounds); the caller decides what they hit. */
	step(input: NetInput, world: World): WeaponEvent[]
	{
		this.yaw = input.yaw;
		this.pitch = input.pitch;
		if (!this.alive)
			return [];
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
