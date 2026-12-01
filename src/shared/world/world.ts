// The solid part of a map: its brushes, and a grid over them so a trace only looks at the brushes
// near it. This is Doom's blockmap idea, minus its famous bug: Doom linked each thing into the one
// block under its center, so a shot that only crossed the block next door missed it. Here a brush
// goes into every cell its bounds touch.
//
// Traces follow Quake 3's CM_TraceThroughBrush (cm_trace.c, id Software, GPL-2.0-or-later): sweep a
// box from start to end and stop just short of the first brush in the way.
import type { Aabb, Vec3 } from "../sim/movement";
import { Brush, boxBrush, dot } from "./brush";

/** Meters per grid cell, across x and z. 4 m is 128 units, the size of Doom's blockmap blocks. */
const CELL = 4;
/** How far a trace stops short of what it hit (Quake's DIST_EPSILON, 1/32 unit). */
export const SURFACE_EPSILON = 1 / 32 / 32;

export interface Trace
{
	/** How much of the way it got, 0 to 1. */
	fraction: number;
	end: Vec3;
	/** The plane it stopped on (pointing back at the mover), or null if nothing was hit. */
	normal: Vec3 | null;
	/** It started inside a brush. */
	startSolid: boolean;
	/** It started inside a brush and never got out: stuck. */
	allSolid: boolean;
}

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

export class World
{
	private readonly cells: number[][] = [];
	private readonly minX: number;
	private readonly minZ: number;
	private readonly columns: number;
	private readonly rows: number;
	/** Per brush: the last query that looked at it, so one spanning several cells is tested once. */
	private readonly checked: Uint32Array;
	private query = 0;

	constructor(readonly brushes: readonly Brush[])
	{
		this.checked = new Uint32Array(brushes.length);
		if (brushes.length === 0)
		{
			this.minX = this.minZ = 0;
			this.columns = this.rows = 0;
			return;
		}
		this.minX = Math.floor(Math.min(...brushes.map((b) => b.bounds.min.x)) / CELL) * CELL;
		this.minZ = Math.floor(Math.min(...brushes.map((b) => b.bounds.min.z)) / CELL) * CELL;
		this.columns = Math.max(1, Math.ceil((Math.max(...brushes.map((b) => b.bounds.max.x)) - this.minX) / CELL));
		this.rows = Math.max(1, Math.ceil((Math.max(...brushes.map((b) => b.bounds.max.z)) - this.minZ) / CELL));
		for (let i = 0; i < this.columns * this.rows; i++)
			this.cells.push([]);
		brushes.forEach((brush, index) =>
		{
			const [x0, z0, x1, z1] = this.cellRange(brush.bounds.min.x, brush.bounds.min.z, brush.bounds.max.x, brush.bounds.max.z);
			for (let z = z0; z <= z1; z++)
				for (let x = x0; x <= x1; x++)
					this.cells[z * this.columns + x]!.push(index);
		});
	}

	/** Plain boxes, every face the same material: tests and the firing range. */
	static fromBoxes(boxes: readonly Aabb[], material = "default"): World
	{
		return new World(boxes.map((box) => boxBrush(box, material)));
	}

	/** Cells covering a rectangle, clamped to the grid: [x0, z0, x1, z1], inclusive. */
	private cellRange(minX: number, minZ: number, maxX: number, maxZ: number): [number, number, number, number]
	{
		const clamp = (v: number, n: number) => Math.min(n - 1, Math.max(0, v));
		return [
			clamp(Math.floor((minX - this.minX) / CELL), this.columns), clamp(Math.floor((minZ - this.minZ) / CELL), this.rows),
			clamp(Math.floor((maxX - this.minX) / CELL), this.columns), clamp(Math.floor((maxZ - this.minZ) / CELL), this.rows),
		];
	}

	/**
	 * Sweeps a box (mins and maxs relative to the position) from start to end. Moves are short, so
	 * this looks at every brush in the cells the whole sweep covers.
	 */
	trace(start: Vec3, end: Vec3, mins: Vec3, maxs: Vec3): Trace
	{
		const work: TraceWork = { start, end, mins, maxs, fraction: 1, normal: null, startSolid: false, allSolid: false };
		const low = { x: Math.min(start.x, end.x) + mins.x - 1, y: Math.min(start.y, end.y) + mins.y - 1, z: Math.min(start.z, end.z) + mins.z - 1 };
		const high = { x: Math.max(start.x, end.x) + maxs.x + 1, y: Math.max(start.y, end.y) + maxs.y + 1, z: Math.max(start.z, end.z) + maxs.z + 1 };
		if (this.columns > 0)
		{
			const query = this.nextQuery();
			const [x0, z0, x1, z1] = this.cellRange(low.x, low.z, high.x, high.z);
			for (let z = z0; z <= z1 && !work.allSolid; z++)
			{
				for (let x = x0; x <= x1 && !work.allSolid; x++)
				{
					for (const index of this.cells[z * this.columns + x]!)
					{
						if (this.checked[index] === query)
							continue;
						this.checked[index] = query;
						const b = this.brushes[index]!.bounds;
						if (b.max.x < low.x || b.min.x > high.x || b.max.y < low.y || b.min.y > high.y || b.max.z < low.z || b.min.z > high.z)
							continue;
						traceBrush(this.brushes[index]!, work);
						if (work.allSolid)
							break;
					}
				}
			}
		}
		return finish(work);
	}

	/**
	 * A point traced along a ray, for bullets: walks the grid cell by cell from the start (Amanatides
	 * and Woo's traversal) and stops at the first cell that holds a hit no later cell could beat.
	 */
	traceRay(origin: Vec3, direction: Vec3, range: number): Trace
	{
		const end = { x: origin.x + direction.x * range, y: origin.y + direction.y * range, z: origin.z + direction.z * range };
		const work: TraceWork = { start: origin, end, mins: ZERO, maxs: ZERO, fraction: 1, normal: null, startSolid: false, allSolid: false };
		if (this.columns === 0)
			return finish(work);
		// The part of the ray over the grid, as fractions of it.
		const dx = end.x - origin.x, dz = end.z - origin.z;
		let enter = 0, exit = 1;
		for (const [o, d, lo, hi] of [[origin.x, dx, this.minX, this.minX + this.columns * CELL], [origin.z, dz, this.minZ, this.minZ + this.rows * CELL]] as const)
		{
			if (Math.abs(d) < 1e-12)
			{
				if (o < lo || o > hi)
					return finish(work);
				continue;
			}
			let t0 = (lo - o) / d, t1 = (hi - o) / d;
			if (t0 > t1)
				[t0, t1] = [t1, t0];
			enter = Math.max(enter, t0);
			exit = Math.min(exit, t1);
		}
		if (enter > exit)
			return finish(work);

		const startX = origin.x + dx * enter, startZ = origin.z + dz * enter;
		let [cx, cz] = this.cellRange(startX, startZ, startX, startZ);
		const stepX = Math.sign(dx), stepZ = Math.sign(dz);
		// Fractions of the ray at which it next crosses a column / row boundary, and per cell.
		const boundaryX = this.minX + (cx + (stepX > 0 ? 1 : 0)) * CELL;
		const boundaryZ = this.minZ + (cz + (stepZ > 0 ? 1 : 0)) * CELL;
		let nextX = stepX === 0 ? Infinity : (boundaryX - origin.x) / dx;
		let nextZ = stepZ === 0 ? Infinity : (boundaryZ - origin.z) / dz;
		const deltaX = stepX === 0 ? Infinity : CELL / Math.abs(dx);
		const deltaZ = stepZ === 0 ? Infinity : CELL / Math.abs(dz);

		const query = this.nextQuery();
		for (;;)
		{
			for (const index of this.cells[cz * this.columns + cx]!)
			{
				if (this.checked[index] === query)
					continue;
				this.checked[index] = query;
				traceBrush(this.brushes[index]!, work);
			}
			const leave = Math.min(nextX, nextZ, exit);
			// Anything not tested yet lies wholly in cells further along, so it can't be hit sooner.
			if (work.fraction <= leave || leave >= exit)
				break;
			if (nextX < nextZ)
			{
				cx += stepX;
				nextX += deltaX;
			}
			else
			{
				cz += stepZ;
				nextZ += deltaZ;
			}
			if (cx < 0 || cz < 0 || cx >= this.columns || cz >= this.rows)
				break;
		}
		return finish(work);
	}

	/** Indices of the brushes whose bounds come within margin of a box, each once. */
	near(box: Aabb, margin = 0): number[]
	{
		const found: number[] = [];
		if (this.columns === 0)
			return found;
		const query = this.nextQuery();
		const [x0, z0, x1, z1] = this.cellRange(box.min.x - margin, box.min.z - margin, box.max.x + margin, box.max.z + margin);
		for (let z = z0; z <= z1; z++)
		{
			for (let x = x0; x <= x1; x++)
			{
				for (const index of this.cells[z * this.columns + x]!)
				{
					if (this.checked[index] === query)
						continue;
					this.checked[index] = query;
					const b = this.brushes[index]!.bounds;
					if (b.max.x >= box.min.x - margin && b.min.x <= box.max.x + margin && b.max.y >= box.min.y - margin
						&& b.min.y <= box.max.y + margin && b.max.z >= box.min.z - margin && b.min.z <= box.max.z + margin)
						found.push(index);
				}
			}
		}
		return found;
	}

	private nextQuery(): number
	{
		this.query++;
		if (this.query >= 0xffffffff)
		{
			this.checked.fill(0);
			this.query = 1;
		}
		return this.query;
	}
}

interface TraceWork
{
	start: Vec3;
	end: Vec3;
	mins: Vec3;
	maxs: Vec3;
	fraction: number;
	normal: Vec3 | null;
	startSolid: boolean;
	allSolid: boolean;
}

function finish(work: TraceWork): Trace
{
	const { start, end, fraction } = work;
	return {
		fraction,
		end: fraction === 1 ? { ...end } : { x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction, z: start.z + (end.z - start.z) * fraction },
		normal: work.normal,
		startSolid: work.startSolid,
		allSolid: work.allSolid,
	};
}

/** cm_trace.c's CM_TraceThroughBrush: grow each plane by the box, then clip the line against them. */
function traceBrush(brush: Brush, work: TraceWork): void
{
	let enter = -1;
	let leave = 1;
	let hit: Vec3 | null = null;
	let getsOut = false;
	let startsOut = false;
	const { start, end, mins, maxs } = work;
	for (const plane of brush.planes)
	{
		const n = plane.normal;
		// The box corner furthest behind the plane touches it first.
		const offset = (n.x < 0 ? maxs.x : mins.x) * n.x + (n.y < 0 ? maxs.y : mins.y) * n.y + (n.z < 0 ? maxs.z : mins.z) * n.z;
		const dist = plane.dist - offset;
		const d1 = dot(start, n) - dist;
		const d2 = dot(end, n) - dist;
		if (d2 > 0)
			getsOut = true;
		// Touching counts as outside (Quake 3 says inside), so standing exactly on a floor isn't stuck.
		if (d1 >= 0)
			startsOut = true;
		// Entirely in front of this plane: misses the brush.
		if (d1 >= 0 && (d2 >= SURFACE_EPSILON || d2 >= d1))
			return;
		if (d1 < 0 && d2 <= 0)
			continue;
		if (d1 > d2)
		{
			const f = Math.max(0, (d1 - SURFACE_EPSILON) / (d1 - d2));
			if (f > enter)
			{
				enter = f;
				hit = n;
			}
		}
		else
		{
			const f = Math.min(1, (d1 + SURFACE_EPSILON) / (d1 - d2));
			if (f < leave)
				leave = f;
		}
	}
	if (!startsOut)
	{
		work.startSolid = true;
		if (!getsOut)
		{
			work.allSolid = true;
			work.fraction = 0;
		}
		return;
	}
	if (enter < leave && enter > -1 && enter < work.fraction)
	{
		work.fraction = Math.max(0, enter);
		work.normal = hit;
	}
}
