// Convex brushes, the way Quake maps are built: each solid is the space behind a set of planes.
// The same planes serve collision (box traces, see world.ts) and drawing (each face's polygon).
import type { Aabb, Vec3 } from "../sim/movement";

/** The points p with dot(normal, p) = dist. normal points out of the brush; inside is behind every plane. */
export interface Plane
{
	normal: Vec3;
	dist: number;
}

export interface Face
{
	plane: Plane;
	/** A convex polygon, counter-clockwise seen from outside (three.js front faces). */
	points: Vec3[];
	/** Texture name in a .map, or a range material name. */
	material: string;
}

export interface Brush
{
	/** The faces' planes plus bevels, so a box traced against them stops exactly at the brush. */
	planes: Plane[];
	faces: Face[];
	bounds: Aabb;
}

export interface BrushSide
{
	plane: Plane;
	material: string;
}

/** Points closer to a plane than this count as on it. */
const ON_EPSILON = 1e-5;
/** Normals closer than this (as 1 - dot) are the same direction. */
const NORMAL_EPSILON = 1e-7;
/** Half the size of the polygon each face starts as, before the other planes trim it. Meters. */
const HUGE = 1e4;

export const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const scale = (a: Vec3, s: number): Vec3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });

export function normalize(v: Vec3): Vec3 | null
{
	const length = Math.hypot(v.x, v.y, v.z);
	return length < 1e-12 ? null : scale(v, 1 / length);
}

/** The plane through three points; Quake's order, so it faces out of the brush when the points come from a .map. */
export function planeFromPoints(a: Vec3, b: Vec3, c: Vec3): Plane | null
{
	const normal = normalize(cross(sub(a, b), sub(c, b)));
	return normal ? { normal, dist: dot(b, normal) } : null;
}

/** A big square on the plane, wound counter-clockwise seen from the front. */
function baseWinding(plane: Plane): Vec3[]
{
	const n = plane.normal;
	const up: Vec3 = Math.abs(n.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
	const u = normalize(cross(up, n))!;
	const v = cross(n, u);
	const center = scale(n, plane.dist);
	const corner = (su: number, sv: number) => add(center, add(scale(u, su * HUGE), scale(v, sv * HUGE)));
	return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

/** Keeps the part of a convex polygon behind the plane. */
function clipWinding(points: Vec3[], plane: Plane): Vec3[]
{
	const distances = points.map((p) => dot(p, plane.normal) - plane.dist);
	if (distances.every((d) => d <= ON_EPSILON))
		return points;
	if (distances.every((d) => d >= -ON_EPSILON))
		return [];
	const out: Vec3[] = [];
	for (let i = 0; i < points.length; i++)
	{
		const p = points[i]!, q = points[(i + 1) % points.length]!;
		const dp = distances[i]!, dq = distances[(i + 1) % points.length]!;
		if (dp <= ON_EPSILON)
			out.push(p);
		if ((dp < -ON_EPSILON && dq > ON_EPSILON) || (dp > ON_EPSILON && dq < -ON_EPSILON))
			out.push(add(p, scale(sub(q, p), dp / (dp - dq))));
	}
	return out;
}

const sameDirection = (a: Vec3, b: Vec3) => dot(a, b) > 1 - NORMAL_EPSILON;

/**
 * Builds a brush from its sides, or null if they don't enclose anything. Sides that end up with no
 * face (outside the others) are dropped.
 */
export function makeBrush(sides: readonly BrushSide[]): Brush | null
{
	// A repeated plane (same direction) keeps only the tighter one.
	const unique: BrushSide[] = [];
	for (const side of sides)
	{
		const same = unique.findIndex((other) => sameDirection(other.plane.normal, side.plane.normal));
		if (same < 0)
			unique.push(side);
		else if (side.plane.dist < unique[same]!.plane.dist)
			unique[same] = side;
	}

	const faces: Face[] = [];
	for (const side of unique)
	{
		let points = baseWinding(side.plane);
		for (const other of unique)
		{
			if (other !== side)
				points = clipWinding(points, other.plane);
			if (points.length === 0)
				break;
		}
		points = dropDuplicates(points);
		if (points.length >= 3)
			faces.push({ plane: side.plane, points, material: side.material });
	}
	if (faces.length < 4)
		return null;

	// Each corner once (faces share them).
	const corners: Vec3[] = [];
	for (const face of faces)
		for (const p of face.points)
			if (!corners.some((q) => Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + Math.abs(p.z - q.z) < ON_EPSILON * 10))
				corners.push(p);
	const bounds: Aabb = { min: { ...corners[0]! }, max: { ...corners[0]! } };
	for (const p of corners)
	{
		for (const axis of ["x", "y", "z"] as const)
		{
			bounds.min[axis] = Math.min(bounds.min[axis], p[axis]);
			bounds.max[axis] = Math.max(bounds.max[axis], p[axis]);
		}
	}
	return { planes: withBevels(faces, corners, bounds), faces, bounds };
}

function dropDuplicates(points: Vec3[]): Vec3[]
{
	return points.filter((p, i) =>
	{
		const q = points[(i + 1) % points.length]!;
		return Math.abs(p.x - q.x) + Math.abs(p.y - q.y) + Math.abs(p.z - q.z) > ON_EPSILON * 10;
	});
}

/**
 * The faces' planes plus Quake 3's bevels (q3map's AddBrushBevels). A box traced against a brush
 * really collides with the brush grown by the box, and that shape has more sides than the brush:
 * flat ones facing along each axis, and ones along each edge. Without them a box stops short of a
 * slanted brush's corners, in mid-air.
 */
function withBevels(faces: readonly Face[], corners: readonly Vec3[], bounds: Aabb): Plane[]
{
	const planes = faces.map((face) => face.plane);
	const has = (normal: Vec3) => planes.some((plane) => sameDirection(plane.normal, normal));
	const axes: Vec3[] = [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }];
	for (const axis of axes)
	{
		for (const sign of [1, -1])
		{
			const normal = scale(axis, sign);
			if (!has(normal))
				planes.push({ normal, dist: sign > 0 ? dot(bounds.max, axis) : -dot(bounds.min, axis) });
		}
	}
	// Edge bevels depend only on the edge's direction, so each direction is tried once. Axis-aligned
	// edges only make axis-aligned planes, which are there already.
	const directions: Vec3[] = [];
	for (const face of faces)
	{
		for (let i = 0; i < face.points.length; i++)
		{
			const edge = normalize(sub(face.points[(i + 1) % face.points.length]!, face.points[i]!));
			if (!edge || Math.max(Math.abs(edge.x), Math.abs(edge.y), Math.abs(edge.z)) > 1 - NORMAL_EPSILON)
				continue;
			if (!directions.some((other) => Math.abs(dot(other, edge)) > 1 - NORMAL_EPSILON))
				directions.push(edge);
		}
	}
	for (const edge of directions)
	{
		for (const axis of axes)
		{
			const found = normalize(cross(axis, edge));
			if (!found)
				continue;
			for (const sign of [1, -1])
			{
				const normal = scale(found, sign);
				if (has(normal))
					continue;
				// The plane touching the brush from that side. Where it only touches a corner it isn't
				// needed, but it's harmless: every such plane has the whole brush behind it.
				let dist = -Infinity;
				for (const p of corners)
					dist = Math.max(dist, dot(p, normal));
				planes.push({ normal, dist });
			}
		}
	}
	return planes;
}

/** An axis-aligned box as a brush, every face one material. */
export function boxBrush(box: Aabb, material: string): Brush
{
	const side = (x: number, y: number, z: number, dist: number): BrushSide => ({ plane: { normal: { x, y, z }, dist }, material });
	return makeBrush([
		side(1, 0, 0, box.max.x), side(-1, 0, 0, -box.min.x),
		side(0, 1, 0, box.max.y), side(0, -1, 0, -box.min.y),
		side(0, 0, 1, box.max.z), side(0, 0, -1, -box.min.z),
	])!;
}
