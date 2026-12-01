// Which parts of the brushes' faces can be seen, for drawing. Brushes in a map overlap and touch, so
// drawn as-is they'd show faces buried in other brushes, and two brushes with a face on the same
// plane would z-fight. Like qbsp's CSG step, each face loses whatever lies inside another solid
// brush; of two faces on the same plane facing the same way, only one is kept.
import type { Aabb, Vec3 } from "../sim/movement";
import { Brush, dot, Face, Plane } from "./brush";
import { World } from "./world";

const ON_EPSILON = 1e-5;

/** The parts of a convex polygon in front of and behind a plane (null where there's none). */
function split(points: readonly Vec3[], plane: Plane): { front: Vec3[] | null; back: Vec3[] | null }
{
	const distances = points.map((p) => dot(p, plane.normal) - plane.dist);
	if (distances.every((d) => d <= ON_EPSILON))
		return { front: null, back: [...points] };
	if (distances.every((d) => d >= -ON_EPSILON))
		return { front: [...points], back: null };
	const front: Vec3[] = [];
	const back: Vec3[] = [];
	for (let i = 0; i < points.length; i++)
	{
		const p = points[i]!, q = points[(i + 1) % points.length]!;
		const dp = distances[i]!, dq = distances[(i + 1) % points.length]!;
		if (dp >= -ON_EPSILON)
			front.push(p);
		if (dp <= ON_EPSILON)
			back.push(p);
		if ((dp < -ON_EPSILON && dq > ON_EPSILON) || (dp > ON_EPSILON && dq < -ON_EPSILON))
		{
			const t = dp / (dp - dq);
			const cut = { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t };
			front.push(cut);
			back.push(cut);
		}
	}
	return { front: front.length >= 3 ? front : null, back: back.length >= 3 ? back : null };
}

function boundsOf(points: readonly Vec3[]): Aabb
{
	const min = { x: Infinity, y: Infinity, z: Infinity }, max = { x: -Infinity, y: -Infinity, z: -Infinity };
	for (const p of points)
	{
		min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); min.z = Math.min(min.z, p.z);
		max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); max.z = Math.max(max.z, p.z);
	}
	return { min, max };
}

/**
 * What's left of a face after taking away what's inside the cutter. sameFacingCut says who wins
 * when the face lies on one of the cutter's faces, facing the same way: true drops the face's part
 * there, false keeps it. (Facing opposite ways means two brushes touching: both go.)
 */
function chop(pieces: Vec3[][], face: Face, cutter: Brush, sameFacingCut: boolean): Vec3[][]
{
	const result: Vec3[][] = [];
	for (const piece of pieces)
	{
		const outside: Vec3[][] = [];
		let inside: Vec3[] | null = piece;
		let keepWhole = false;
		for (const side of cutter.faces)
		{
			const plane = side.plane;
			const facing = dot(plane.normal, face.plane.normal);
			if (Math.abs(Math.abs(facing) - 1) < 1e-9 && Math.abs(plane.dist - facing * face.plane.dist) < ON_EPSILON)
			{
				if (facing > 0 && !sameFacingCut)
				{
					keepWhole = true;
					break;
				}
				continue;
			}
			const parts = split(inside, plane);
			if (parts.front)
				outside.push(parts.front);
			inside = parts.back;
			if (!inside)
				break;
		}
		// Whatever is still inside after every plane is buried in the cutter, and goes.
		if (keepWhole)
			result.push(piece);
		else
			result.push(...outside);
	}
	return result;
}

export interface VisibleFace
{
	face: Face;
	/** Convex polygons, wound like the face. */
	pieces: Vec3[][];
}

/**
 * The visible parts of the faces of the world's brushes, or (with decor) of the decor brushes,
 * clipped by the world's brushes that cut (cuts: not invisible helpers like clip brushes).
 */
export function visibleFaces(world: World, cuts: (brush: Brush) => boolean, decor?: readonly Brush[]): VisibleFace[]
{
	const out: VisibleFace[] = [];
	const drawn = decor ?? world.brushes;
	drawn.forEach((brush, index) =>
	{
		for (const face of brush.faces)
		{
			let pieces: Vec3[][] = [face.points];
			for (const other of world.near(boundsOf(face.points), ON_EPSILON * 10))
			{
				if (!decor && other === index)
					continue;
				const cutter = world.brushes[other]!;
				if (!cuts(cutter))
					continue;
				// Same plane, same way: the later brush's face wins, so exactly one is drawn.
				pieces = chop(pieces, face, cutter, decor ? true : other > index);
				if (pieces.length === 0)
					break;
			}
			if (pieces.length > 0)
				out.push({ face, pieces });
		}
	});
	return out;
}
