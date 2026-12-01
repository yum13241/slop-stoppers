// Hitscan: where each bullet of a shot stops, against the map's brushes and the players' boxes.
// Shared so the server decides hits and the shooter's client can draw its own wall impacts
// right away instead of waiting a round trip.
import { Aabb } from "../sim/movement";
import { World } from "../world/world";

export type Vec = [number, number, number];

export interface TraceTarget
{
	id: number;
	box: Aabb;
}

export interface BulletResult
{
	end: Vec;
	distance: number;
	/** The player it hit, or null for the world (or nothing, at full range). */
	target: number | null;
	/** Whether it stopped on a wall or the floor (not just at the end of its range). */
	hitWorld: boolean;
}

/** Yaw and pitch (radians, three.js convention) to a unit vector: yaw 0 looks down -Z. */
export function aimDirection(yaw: number, pitch: number): Vec
{
	const c = Math.cos(pitch);
	return [-Math.sin(yaw) * c, Math.sin(pitch), -Math.cos(yaw) * c];
}

/** Distance along the ray to the box, or Infinity. The slab method. */
export function rayBox(origin: Vec, dir: Vec, box: Aabb): number
{
	let near = 0;
	let far = Infinity;
	const min = [box.min.x, box.min.y, box.min.z];
	const max = [box.max.x, box.max.y, box.max.z];
	for (let axis = 0; axis < 3; axis++)
	{
		const o = origin[axis]!, d = dir[axis]!;
		if (Math.abs(d) < 1e-12)
		{
			if (o < min[axis]! || o > max[axis]!)
				return Infinity;
			continue;
		}
		let t1 = (min[axis]! - o) / d;
		let t2 = (max[axis]! - o) / d;
		if (t1 > t2)
			[t1, t2] = [t2, t1];
		near = Math.max(near, t1);
		far = Math.min(far, t2);
		if (near > far)
			return Infinity;
	}
	return near;
}

/**
 * Traces one shot. bullets carry their spread in degrees (Doom style: positive yaw turns left,
 * positive pitch looks up), added to the aim. range is meters.
 */
export function traceBullets(origin: Vec, yaw: number, pitch: number, bullets: readonly { yaw: number; pitch: number }[], range: number, world: World, targets: readonly TraceTarget[]): BulletResult[]
{
	const toRadians = Math.PI / 180;
	return bullets.map((bullet) =>
	{
		const dir = aimDirection(yaw + bullet.yaw * toRadians, pitch + bullet.pitch * toRadians);
		const wall = world.traceRay({ x: origin[0], y: origin[1], z: origin[2] }, { x: dir[0], y: dir[1], z: dir[2] }, range);
		let best = wall.fraction * range;
		const hitWorld = wall.normal !== null || wall.allSolid;
		let target: number | null = null;
		for (const candidate of targets)
		{
			const t = rayBox(origin, dir, candidate.box);
			if (t < best)
			{
				best = t;
				target = candidate.id;
			}
		}
		const end: Vec = [origin[0] + dir[0] * best, origin[1] + dir[1] * best, origin[2] + dir[2] * best];
		return { end, distance: best, target, hitWorld: target === null && hitWorld };
	});
}

/** A player's hitbox: their collision box, like Doom and Quake. */
export function playerBox(x: number, y: number, z: number, radius: number, height: number): Aabb
{
	return { min: { x: x - radius, y, z: z - radius }, max: { x: x + radius, y: y + height, z: z + radius } };
}
