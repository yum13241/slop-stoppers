// Player movement, shared by client prediction and the server, stepped at 35 Hz like everything else.
//
// "quake" follows Quake's player movement (PM_Friction, PM_Accelerate, PM_AirAccelerate and the
// jump-before-friction order from QuakeWorld's pmove.c, id Software, GPL-2.0-or-later). With
// Player.AirWishCap 30 it's QuakeWorld's strafe-jumping; with 0 it's Quake 3's air control.
// "doom" follows Doom's: thrust plus multiplicative friction, with GZDoom's air control and the air
// friction GZDoom derives from it.
// Player.AirStepUp works like Quake 3's PM_StepSlideMove in the air: hopping into a step's face lifts
// you onto it instead of stopping you dead the way QuakeWorld does.
// Autojump and the hard air-speed cap come from ZMovement, a GZDoom mod by Ivory Duke, who gave
// permission to use it freely. Thank you my man Ivory. (See THIRD_PARTY.md.)
// The soft/hard caps applied on each jump work like the Minecraft "Squake" mod's: speed past the
// soft cap is cut on every hop, so strafe-jumping still pays off but can't run away.
//
// Positions are meters; properties are in Quake/Doom units so they compare directly with those
// games' numbers (32 units per meter).
import { ClassInfo } from "../defs/compile";

export const UNITS_PER_METER = 32;
const TICRATE = 35;
const DT = 1 / TICRATE;
const EPSILON = 1e-4;

export interface Vec3
{
	x: number;
	y: number;
	z: number;
}

/** Axis-aligned box in meters. The floor is just a big box. */
export interface Aabb
{
	min: Vec3;
	max: Vec3;
}

export interface MoveInput
{
	/** -1..1 each, from keys or a stick. */
	forward: number;
	side: number;
	jump: boolean;
	/** Radians; 0 looks down -Z, positive turns left (three.js camera convention). */
	yaw: number;
}

export interface MoveParams
{
	type: "quake" | "doom";
	// Quake (per-second values, in meters after conversion)
	maxSpeed: number;
	accelerate: number;
	airAccelerate: number;
	airWishCap: number;
	friction: number;
	stopSpeed: number;
	// Doom (per tic, in meters after conversion)
	thrust: number;
	doomFriction: number;
	airControl: number;
	// Shared
	gravity: number;
	jumpZ: number;
	autoJump: boolean;
	/**
	 * Ground acceleration (not friction) on a jump's takeoff tic. Without it, QuakeWorld's 30-unit air
	 * wish cap means holding forward + jump from a standstill hops in place at 30 ups forever.
	 */
	jumpAccel: boolean;
	maxHopSpeed: number;
	/** Step up ledges (up to stepHeight) while airborne and not rising, like Quake 3. */
	airStepUp: boolean;
	/** Squake-style caps, as multiples of maxSpeed, checked on each jump; 0 turns one off. */
	hopSoftCap: number;
	hopSoftCapKeep: number;
	hopHardCap: number;
	stepHeight: number;
	radius: number;
	height: number;
	viewHeight: number;
}

/** Reads Player.* properties from a DECORATE player class (see public/game/decorate/player.txt). */
export function moveParams(info: ClassInfo): MoveParams
{
	const get = (name: string, fallback: number) => Number(info.properties.get(`player.${name}`)?.[0] ?? fallback);
	const meters = (name: string, fallback: number) => get(name, fallback) / UNITS_PER_METER;
	const type = String(info.properties.get("player.movetype")?.[0] ?? "quake").toLowerCase();
	return {
		type: type === "doom" ? "doom" : "quake",
		maxSpeed: meters("maxspeed", 320),
		accelerate: get("accelerate", 10),
		airAccelerate: get("airaccelerate", 1),
		airWishCap: meters("airwishcap", 0),
		friction: get("friction", 6),
		stopSpeed: meters("stopspeed", 100),
		thrust: meters("thrust", 1.5625),
		doomFriction: get("doomfriction", 0.90625),
		airControl: get("aircontrol", 1 / 256),
		gravity: meters("gravity", 800),
		jumpZ: meters("jumpz", 270),
		autoJump: get("autojump", 1) !== 0,
		jumpAccel: get("jumpaccel", 0) !== 0,
		maxHopSpeed: meters("maxhopspeed", 0),
		airStepUp: get("airstepup", 0) !== 0,
		hopSoftCap: get("hopsoftcap", 0),
		hopSoftCapKeep: get("hopsoftcapkeep", 1),
		hopHardCap: get("hophardcap", 0),
		stepHeight: meters("stepheight", 18),
		radius: meters("radius", 14),
		height: meters("height", 56),
		viewHeight: meters("viewheight", 50),
	};
}

/** Everything tick() reads and writes, so the client can rewind to the server's state and replay. */
export interface MoverState
{
	position: Vec3;
	velocity: Vec3;
	onGround: boolean;
	jumpLatched: boolean;
	lastWish: boolean;
}

export class PlayerMover
{
	/** Feet, center of the box. */
	readonly position: Vec3 = { x: 0, y: 0, z: 0 };
	readonly velocity: Vec3 = { x: 0, y: 0, z: 0 };
	onGround = false;
	/**
	 * QuakeWorld's "don't pogo stick" bit: set only when a jump actually happens, cleared when jump is
	 * released. So pressing jump again in the air and holding it jumps on the exact landing tic.
	 */
	private jumpLatched = false;

	constructor(public params: MoveParams)
	{
	}

	save(): MoverState
	{
		return { position: { ...this.position }, velocity: { ...this.velocity }, onGround: this.onGround, jumpLatched: this.jumpLatched, lastWish: this.lastWish };
	}

	load(state: MoverState): void
	{
		Object.assign(this.position, state.position);
		Object.assign(this.velocity, state.velocity);
		this.onGround = state.onGround;
		this.jumpLatched = state.jumpLatched;
		this.lastWish = state.lastWish;
	}

	get horizontalSpeed(): number
	{
		return Math.hypot(this.velocity.x, this.velocity.z);
	}

	tick(input: MoveInput, world: readonly Aabb[]): void
	{
		const p = this.params;
		const forward = { x: -Math.sin(input.yaw), z: -Math.cos(input.yaw) };
		const right = { x: Math.cos(input.yaw), z: -Math.sin(input.yaw) };
		let wishX = forward.x * input.forward + right.x * input.side;
		let wishZ = forward.z * input.forward + right.z * input.side;
		const wishLength = Math.hypot(wishX, wishZ);
		if (wishLength > 0)
		{
			wishX /= wishLength;
			wishZ /= wishLength;
		}
		const moving = wishLength > 0;

		this.onGround = this.checkGround(world);

		// Jump before friction (QuakeWorld's order): landing with jump held skips the friction tic,
		// which is what lets a bunnyhop keep its speed.
		if (!input.jump)
			this.jumpLatched = false;
		if (input.jump && this.onGround && (p.autoJump || !this.jumpLatched))
		{
			if (p.jumpAccel && moving && p.type === "quake")
				this.accelerate(wishX, wishZ, p.maxSpeed, p.maxSpeed, p.accelerate);
			this.velocity.y = p.jumpZ;
			this.onGround = false;
			this.jumpLatched = true;
			this.applyHopCaps();
		}

		if (p.type === "quake")
			this.quakeMove(wishX, wishZ, moving);
		else
			this.doomMove(wishX, wishZ, moving);

		if (!this.onGround)
		{
			// Half the gravity before the move and half after: at 35 Hz a whole tic up front would
			// shave a few units off every jump.
			this.velocity.y -= p.gravity * DT / 2;
			// ZMovement-style cap: momentum carries through hops but can't be built up forever.
			const speed = this.horizontalSpeed;
			if (p.maxHopSpeed > 0 && speed > p.maxHopSpeed)
			{
				this.velocity.x *= p.maxHopSpeed / speed;
				this.velocity.z *= p.maxHopSpeed / speed;
			}
		}
		else
			this.velocity.y = 0;

		this.slideMove(world);

		if (!this.onGround)
		{
			this.velocity.y -= p.gravity * DT / 2;
			if (p.type === "doom")
			{
				// GZDoom: more air control comes with air friction, so air speed levels off.
				const airFriction = p.airControl <= 1 / 256 ? 1 : 1.0004 - 0.0941 * p.airControl;
				this.velocity.x *= airFriction;
				this.velocity.z *= airFriction;
			}
		}
		// Doom moves with this tic's momentum first and applies friction afterwards (P_XYMovement),
		// which is why its top speed is thrust / (1 - friction), not a little less.
		else if (p.type === "doom")
			this.doomFriction(this.lastWish);
	}

	private lastWish = false;

	private applyHopCaps(): void
	{
		const p = this.params;
		const speed = this.horizontalSpeed;
		let capped = speed;
		const soft = p.hopSoftCap * p.maxSpeed;
		if (p.hopSoftCap > 0 && capped > soft)
			capped = soft + (capped - soft) * p.hopSoftCapKeep;
		const hard = p.hopHardCap * p.maxSpeed;
		if (p.hopHardCap > 0 && capped > hard)
			capped = hard;
		if (capped < speed)
		{
			this.velocity.x *= capped / speed;
			this.velocity.z *= capped / speed;
		}
	}

	private doomFriction(moving: boolean): void
	{
		const v = this.velocity;
		v.x *= this.params.doomFriction;
		v.z *= this.params.doomFriction;
		if (!moving && this.horizontalSpeed < (0x1000 / 65536) * TICRATE / UNITS_PER_METER)
			v.x = v.z = 0;
	}

	private quakeMove(wishX: number, wishZ: number, moving: boolean): void
	{
		const p = this.params;
		const v = this.velocity;
		const wishSpeed = moving ? p.maxSpeed : 0;

		if (this.onGround)
		{
			// PM_Friction
			const speed = this.horizontalSpeed;
			if (speed < 1 / UNITS_PER_METER)
			{
				v.x = v.z = 0;
			}
			else
			{
				const control = speed < p.stopSpeed ? p.stopSpeed : speed;
				const scale = Math.max(0, speed - control * p.friction * DT) / speed;
				v.x *= scale;
				v.z *= scale;
			}
			// PM_Accelerate
			this.accelerate(wishX, wishZ, wishSpeed, wishSpeed, p.accelerate);
		}
		else if (moving)
		{
			// PM_AirAccelerate: QuakeWorld caps the speed you can add toward (30 units), but still
			// accelerates by the full wishspeed, which is what makes strafe-jumping work.
			const capped = p.airWishCap > 0 ? Math.min(wishSpeed, p.airWishCap) : wishSpeed;
			this.accelerate(wishX, wishZ, capped, wishSpeed, p.airAccelerate);
		}
	}

	private accelerate(wishX: number, wishZ: number, addUpTo: number, wishSpeed: number, accel: number): void
	{
		const current = this.velocity.x * wishX + this.velocity.z * wishZ;
		const add = addUpTo - current;
		if (add <= 0)
			return;
		const amount = Math.min(accel * wishSpeed * DT, add);
		this.velocity.x += amount * wishX;
		this.velocity.z += amount * wishZ;
	}

	private doomMove(wishX: number, wishZ: number, moving: boolean): void
	{
		const p = this.params;
		const v = this.velocity;
		// P_Thrust: thrust is units per tic added per tic; in the air GZDoom scales it by aircontrol.
		const thrust = p.thrust * TICRATE * (this.onGround ? 1 : p.airControl);
		if (moving)
		{
			v.x += wishX * thrust;
			v.z += wishZ * thrust;
		}
		// Friction (FRICTION per tic, and a dead stop below STOPSPEED with no input) runs after the move.
		this.lastWish = moving;
	}

	// Collision: move one axis at a time against boxes so you slide along walls, with Quake's
	// step-up (walk up anything up to stepHeight) and step-down (stay glued going down stairs).
	private slideMove(world: readonly Aabb[]): void
	{
		const p = this.params;
		const wasOnGround = this.onGround;
		const dx = this.velocity.x * DT, dz = this.velocity.z * DT;

		for (const [axis, delta] of [["x", dx], ["z", dz]] as const)
		{
			if (delta === 0)
				continue;
			const before = this.position[axis];
			if (this.moveAxis(axis, delta, world))
				continue;
			// Blocked: if we're on the ground (or airborne and not rising, with AirStepUp), try again from
			// stepHeight up, then settle back down.
			if (wasOnGround || (p.airStepUp && this.velocity.y <= 0))
			{
				const blockedAt = this.position[axis];
				const startY = this.position.y;
				this.position[axis] = before;
				if (this.moveAxis("y", p.stepHeight, world))
				{
					this.moveAxis(axis, delta, world);
					if (Math.abs(this.position[axis] - before) > Math.abs(blockedAt - before) + EPSILON)
					{
						this.moveAxis("y", -p.stepHeight, world);
						continue;
					}
				}
				this.position.y = startY;
				this.position[axis] = blockedAt;
			}
			this.velocity[axis] = 0;
		}

		const dy = this.velocity.y * DT;
		if (!this.moveAxis("y", dy, world))
		{
			if (this.velocity.y < 0)
				this.onGround = true;
			this.velocity.y = 0;
		}
		else if (wasOnGround && this.velocity.y <= 0)
		{
			// Step down: walking off a small ledge keeps you on the ground instead of a tiny fall.
			const startY = this.position.y;
			if (this.moveAxis("y", -p.stepHeight, world))
				this.position.y = startY;
			else
				this.onGround = true;
		}
	}

	/** Moves along one axis; returns false (and stops at contact) if something was in the way. */
	private moveAxis(axis: "x" | "y" | "z", delta: number, world: readonly Aabb[]): boolean
	{
		this.position[axis] += delta;
		let clear = true;
		for (const box of world)
		{
			if (!this.overlaps(box))
				continue;
			clear = false;
			const p = this.params;
			if (axis === "y")
				this.position.y = delta > 0 ? box.min.y - p.height - EPSILON : box.max.y + EPSILON;
			else
				this.position[axis] = delta > 0 ? box.min[axis] - p.radius - EPSILON : box.max[axis] + p.radius + EPSILON;
		}
		return clear;
	}

	private overlaps(box: Aabb): boolean
	{
		const { x, y, z } = this.position;
		const { radius: r, height: h } = this.params;
		return x + r > box.min.x && x - r < box.max.x
			&& y + h > box.min.y && y < box.max.y
			&& z + r > box.min.z && z - r < box.max.z;
	}

	private checkGround(world: readonly Aabb[]): boolean
	{
		if (this.velocity.y > 0)
			return false;
		const { x, y, z } = this.position;
		const r = this.params.radius;
		return world.some((box) => x + r > box.min.x && x - r < box.max.x && z + r > box.min.z && z - r < box.max.z
			&& y >= box.max.y - 0.01 && y <= box.max.y + 0.02);
	}
}
