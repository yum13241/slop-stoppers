// The firing range as data, so the server and the client agree on every wall: the server
// collides and traces against these boxes, the client draws them. A stand-in until real maps.
import { Aabb } from "../sim/movement";

export interface ArenaBlock
{
	/** Meters: center on the ground, then width (x), height, depth (z). */
	x: number;
	z: number;
	w: number;
	h: number;
	d: number;
	dark: boolean;
}

export interface SpawnSpot
{
	x: number;
	z: number;
	/** Radians, three.js convention: 0 looks down -Z. */
	yaw: number;
}

export interface Arena
{
	blocks: ArenaBlock[];
	/** Collision boxes: the blocks plus the floor. */
	solids: Aabb[];
	spawns: SpawnSpot[];
	/** Where the practice dummies stand, and which character model each one uses. */
	dummies: { x: number; z: number; model: string }[];
}

function buildBlocks(): ArenaBlock[]
{
	const blocks: ArenaBlock[] = [];
	const add = (x: number, z: number, w: number, h: number, d: number, dark = false) => blocks.push({ x, z, w, h, d, dark });
	// Distance markers and some cover.
	for (const z of [-5, -15, -30, -50])
	{
		add(-6, z, 1, 0.5, 1, true);
		add(6, z, 1, 0.5, 1, true);
	}
	add(-9, -10, 2, 2, 2);
	add(10, -22, 4, 1.2, 1);
	add(-12, -40, 6, 3, 1);
	add(0, -70, 40, 6, 2);
	// Movement test bits: stairs (0.25 m steps, under the 18-unit step height), a platform you can
	// jump onto (Quake's jump clears about 1.4 m), and one you can't (2 m).
	for (let i = 1; i <= 4; i++)
		add(13, 4 - i * 1.2, 3, 0.25 * i, 1.2, true);
	add(13, -3.5, 3, 1.0, 2.4);
	add(16.5, 2, 2, 1.2, 2);
	add(16.5, -1, 2, 2, 2);
	add(-20, -30, 1, 6, 80);
	add(20, -30, 1, 6, 80);
	// Walls closing off the ends, so nobody walks out of the map.
	add(0, 11, 41, 6, 1);
	return blocks;
}

export function rangeArena(): Arena
{
	const blocks = buildBlocks();
	const solids: Aabb[] = [
		// The floor, under the whole arena.
		{ min: { x: -200, y: -1, z: -200 }, max: { x: 200, y: 0, z: 200 } },
		...blocks.map((b) => ({ min: { x: b.x - b.w / 2, y: 0, z: b.z - b.d / 2 }, max: { x: b.x + b.w / 2, y: b.h, z: b.z + b.d / 2 } })),
	];
	return {
		blocks,
		solids,
		spawns: [
			{ x: 0, z: 8, yaw: 0 },
			{ x: -10, z: 6, yaw: 0 },
			{ x: 10, z: 6, yaw: 0 },
			{ x: -16, z: -20, yaw: -Math.PI / 2 },
			{ x: 16, z: -45, yaw: Math.PI / 2 },
			{ x: -16, z: -60, yaw: -Math.PI / 2 },
			{ x: 8, z: -62, yaw: Math.PI },
			{ x: -4, z: -25, yaw: Math.PI },
		],
		dummies: [
			{ x: -2, z: -5, model: "a" }, { x: 2, z: -5, model: "k" }, { x: -3, z: -15, model: "c" }, { x: 3, z: -15, model: "r" },
			{ x: 0, z: -30, model: "g" }, { x: -4, z: -50, model: "m" }, { x: 4, z: -50, model: "h" },
		],
	};
}
