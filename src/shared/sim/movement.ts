// Player movement, shared by client prediction and the server, stepped at 35 Hz like everything else.
//
// "quake" follows Quake's player movement (PM_Friction, PM_Accelerate, PM_AirAccelerate and the
// jump-before-friction order from QuakeWorld's pmove.c, id Software, GPL-2.0-or-later). With
// Player.AirWishCap 30 it's QuakeWorld's strafe-jumping; with 0 it's Quake 3's air control.
// "doom" follows Doom's: thrust plus multiplicative friction, with GZDoom's air control and the air
// friction GZDoom derives from it, in GZDoom's order (a tic's thrust and friction go by where it
// started, on the ground or in the air). Unlike GZDoom, thrust never raises your speed past running
// speed, so air control only steers and hopping isn't faster than running.
// Player.AirStepUp works like Quake 3's PM_StepSlideMove in the air: hopping into a step's face lifts
// you onto it instead of stopping you dead the way QuakeWorld does.
// Autojump and the hard air-speed cap come from ZMovement, a GZDoom mod by Ivory Duke, who gave
// permission to use it freely. Thank you my man Ivory. (See THIRD_PARTY.md.)
// The soft/hard caps applied on each jump work like the Minecraft "Squake" mod's: speed past the
// soft cap is cut on every hop, so strafe-jumping still pays off but can't run away.
//
// Collision sweeps the player's box through the map's brushes (see world/world.ts) and slides
// along what it hits, like QuakeWorld's PM_FlyMove and PM_GroundMove, with Quake 3's ground check.
//
// Positions are meters; properties are in Quake/Doom units so they compare directly with those
// games' numbers (32 units per meter).
import { ClassInfo } from "../defs/compile";
import { cross, dot, normalize } from "../world/brush";
import type { Trace, World } from "../world/world";

export const UNITS_PER_METER = 32;
const TICRATE = 35;
const DT = 1 / TICRATE;
const EPSILON = 1e-4;
/** How far under your feet still counts as standing on something. */
const GROUND_PROBE = 0.02;
/** Quake's MIN_WALK_NORMAL: floors are at most about 45 degrees; steeper slopes are slid down. */
const MIN_WALK_NORMAL = 0.7;
/** Quake 3: moving off the floor faster than this (10 units/s) is a jump, not walking up a slope. */
const JUMP_AWAY_SPEED = 10 / UNITS_PER_METER;
/** Quake's STOP_EPSILON: velocity components under 0.1 units/s become 0. */
const STOP_EPSILON = 0.1 / UNITS_PER_METER;
const MAX_BUMPS = 4;
const MAX_CLIP_PLANES = 5;

export interface Vec3
{
	x: number;
	y: number;
	z: number;
}

/** Axis-aligned box in meters. */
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
	/**
	 * Doom movement's friction per tic in the air. 0 (the default) uses GZDoom's, which comes from
	 * airControl: none at 1/256, more as air control goes up.
	 */
	doomAirFriction: number;
	/**
	 * Make moving diagonally no faster than straight. Off, forward and side thrust add up as in
	 * Doom, so a diagonal is about 1.41 times as fast. Quake movement is always capped at maxSpeed.
	 */
	normalizeMove: boolean;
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
		doomAirFriction: get("doomairfriction", 0),
		normalizeMove: get("normalizemove", 1) !== 0,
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

	/**
	 * How fast the last tick actually moved you across the ground, in meters per second: what a
	 * speedometer should show. Doom applies friction after the move, so velocity reads lower.
	 */
	movedSpeed = 0;

	get horizontalSpeed(): number
	{
		return Math.hypot(this.velocity.x, this.velocity.z);
	}

	tick(input: MoveInput, world: World): void
	{
		const p = this.params;
		const forward = { x: -Math.sin(input.yaw), z: -Math.cos(input.yaw) };
		const right = { x: Math.cos(input.yaw), z: -Math.sin(input.yaw) };
		let wishX = forward.x * input.forward + right.x * input.side;
		let wishZ = forward.z * input.forward + right.z * input.side;
		const wishLength = Math.hypot(wishX, wishZ);
		if (wishLength > 0 && (p.normalizeMove || p.type === "quake"))
		{
			wishX /= wishLength;
			wishZ /= wishLength;
		}
		const moving = wishLength > 0;

		this.onGround = this.groundTrace(world) !== null;
		// Doom movement thrusts and applies friction as if you're where this tic started (GZDoom
		// moves you sideways before it moves you up or down): a takeoff tic gets ground thrust and
		// friction, and a landing tic gets air control and air friction.
		const grounded = this.onGround;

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
			this.doomMove(wishX, wishZ, moving, grounded);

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

		const from = { x: this.position.x, z: this.position.z };
		this.slideMove(world);
		this.movedSpeed = Math.hypot(this.position.x - from.x, this.position.z - from.z) / DT;

		if (!this.onGround)
			this.velocity.y -= p.gravity * DT / 2;
		if (p.type !== "doom")
			return;
		// Doom moves with this tic's momentum first and applies friction afterwards (P_XYMovement),
		// which is why its top speed is thrust / (1 - friction), not a little less.
		if (grounded)
			this.doomFriction(this.lastWish);
		else
		{
			// GZDoom: more air control comes with air friction, so air speed levels off.
			const airFriction = p.doomAirFriction > 0 ? p.doomAirFriction
				: p.airControl <= 1 / 256 ? 1 : 1.0004 - 0.0941 * p.airControl;
			this.velocity.x *= airFriction;
			this.velocity.z *= airFriction;
		}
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

	private doomMove(wishX: number, wishZ: number, moving: boolean, grounded: boolean): void
	{
		const p = this.params;
		const v = this.velocity;
		// P_Thrust: thrust is units per tic added per tic; in the air GZDoom scales it by aircontrol.
		const thrust = p.thrust * TICRATE * (grounded ? 1 : p.airControl);
		if (moving)
		{
			const before = this.horizontalSpeed;
			v.x += wishX * thrust;
			v.z += wishZ * thrust;
			// Thrust never raises your speed past running speed in this direction (what the move uses
			// at full run, thrust / (1 - friction)), or past what you had if that's faster. Running
			// reaches it exactly, so this only matters in the air, where air control can steer but
			// not speed you up, and on a takeoff tic, whose ground thrust would otherwise add to the
			// speed carried through the air.
			const run = p.thrust * TICRATE / (1 - p.doomFriction) * Math.hypot(wishX, wishZ);
			const limit = Math.max(before, run);
			const after = this.horizontalSpeed;
			if (after > limit)
			{
				v.x *= limit / after;
				v.z *= limit / after;
			}
		}
		// Friction (FRICTION per tic, and a dead stop below STOPSPEED with no input) runs after the move.
		this.lastWish = moving;
	}

	private get mins(): Vec3
	{
		return { x: -this.params.radius, y: 0, z: -this.params.radius };
	}

	private get maxs(): Vec3
	{
		return { x: this.params.radius, y: this.params.height, z: this.params.radius };
	}

	private trace(world: World, start: Vec3, end: Vec3): Trace
	{
		return world.trace(start, end, this.mins, this.maxs);
	}

	/**
	 * Quake 3's PM_GroundTrace: the floor right under you, or null in the air. Too steep a slope
	 * isn't a floor (you slide down it), and moving away from the floor means you just jumped.
	 */
	private groundTrace(world: World): Vec3 | null
	{
		const p = this.position;
		const trace = this.trace(world, p, { x: p.x, y: p.y - GROUND_PROBE, z: p.z });
		if (trace.allSolid || !trace.normal || trace.normal.y < MIN_WALK_NORMAL)
			return null;
		if (this.velocity.y > 0 && dot(this.velocity, trace.normal) > JUMP_AWAY_SPEED)
			return null;
		return trace.normal;
	}

	private slideMove(world: World): void
	{
		const p = this.params;
		const wasOnGround = this.onGround;
		this.stepSlideMove(world, wasOnGround || (p.airStepUp && this.velocity.y <= 0));

		let ground = this.groundTrace(world);
		if (!ground && wasOnGround && this.velocity.y <= 0)
		{
			// Step down: walking off a small ledge, or down a slope, keeps you on the ground instead of
			// a string of tiny falls.
			const pos = this.position;
			const trace = this.trace(world, pos, { x: pos.x, y: pos.y - p.stepHeight, z: pos.z });
			if (!trace.allSolid && trace.normal && trace.normal.y >= MIN_WALK_NORMAL)
			{
				Object.assign(this.position, trace.end);
				ground = trace.normal;
			}
		}
		this.onGround = ground !== null;
		if (this.onGround && this.velocity.y < 0)
			this.velocity.y = 0;
	}

	/**
	 * QuakeWorld's PM_GroundMove (Quake 3's PM_StepSlideMove in the air): slide, and if something
	 * was in the way, also try the same move from stepHeight up, pressed back down onto a floor.
	 * The one that gets further wins.
	 */
	private stepSlideMove(world: World, canStep: boolean): void
	{
		const start = { ...this.position };
		const startVelocity = { ...this.velocity };
		if (!this.flyMove(world) || !canStep)
			return;
		const down = { ...this.position };
		const downVelocity = { ...this.velocity };
		const useDown = () =>
		{
			Object.assign(this.position, down);
			Object.assign(this.velocity, downVelocity);
		};

		const up = this.trace(world, start, { x: start.x, y: start.y + this.params.stepHeight, z: start.z });
		const raised = up.end.y - start.y;
		if (up.allSolid || raised <= 0)
			return useDown();
		Object.assign(this.position, up.end);
		Object.assign(this.velocity, startVelocity);
		this.flyMove(world);
		const pos = this.position;
		const press = this.trace(world, pos, { x: pos.x, y: pos.y - raised, z: pos.z });
		if (press.allSolid || !press.normal || press.normal.y < MIN_WALK_NORMAL)
			return useDown();
		Object.assign(this.position, press.end);
		const upDistance = Math.hypot(pos.x - start.x, pos.z - start.z);
		const downDistance = Math.hypot(down.x - start.x, down.z - start.z);
		if (upDistance <= downDistance + EPSILON)
			return useDown();
		// Landed on the step: lose the speed into it (a fall's, in the air).
		clipVelocity(this.velocity, press.normal, this.velocity);
	}

	/**
	 * Quake's SV_FlyMove / PM_FlyMove: move along the velocity, and on hitting something, take away
	 * the part of the velocity going into it and carry on with what's left of the tic. Two surfaces
	 * at once (a corner) leave only the line where they meet. Returns whether anything was hit.
	 */
	private flyMove(world: World): boolean
	{
		const v = this.velocity;
		const primal = { ...v };
		let original = { ...v };
		const planes: Vec3[] = [];
		let timeLeft = DT;
		let blocked = false;
		const stop = () =>
		{
			v.x = v.y = v.z = 0;
		};
		for (let bump = 0; bump < MAX_BUMPS; bump++)
		{
			const pos = this.position;
			const trace = this.trace(world, pos, { x: pos.x + v.x * timeLeft, y: pos.y + v.y * timeLeft, z: pos.z + v.z * timeLeft });
			if (trace.allSolid)
			{
				stop();
				return true;
			}
			if (trace.fraction > 0)
			{
				Object.assign(this.position, trace.end);
				original = { ...v };
				planes.length = 0;
			}
			if (!trace.normal)
				break;
			blocked = true;
			timeLeft -= timeLeft * trace.fraction;
			if (planes.length >= MAX_CLIP_PLANES)
			{
				stop();
				break;
			}
			planes.push(trace.normal);

			// Find a plane whose slide doesn't run into any of the others.
			let i = 0;
			for (; i < planes.length; i++)
			{
				clipVelocity(original, planes[i]!, v);
				if (planes.every((other, j) => j === i || dot(v, other) >= 0))
					break;
			}
			if (i === planes.length)
			{
				// Along the crease of two planes, or stuck in a corner of three.
				const crease = planes.length === 2 ? normalize(cross(planes[0]!, planes[1]!)) : null;
				if (!crease)
				{
					stop();
					break;
				}
				const along = dot(crease, v);
				v.x = crease.x * along;
				v.y = crease.y * along;
				v.z = crease.z * along;
			}
			// Turned back against where we were going: stop, rather than jitter in a sloped corner.
			if (dot(v, primal) <= 0)
			{
				stop();
				break;
			}
		}
		return blocked;
	}
}

/** Quake's PM_ClipVelocity (overbounce 1): the velocity minus its part going into the plane. */
function clipVelocity(velocity: Vec3, normal: Vec3, out: Vec3): void
{
	const into = dot(velocity, normal);
	for (const axis of ["x", "y", "z"] as const)
	{
		const value = velocity[axis] - normal[axis] * into;
		out[axis] = Math.abs(value) < STOP_EPSILON ? 0 : value;
	}
}

