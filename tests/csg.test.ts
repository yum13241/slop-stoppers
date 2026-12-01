import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hidesFaces, loadMap } from "../src/shared/game/arena";
import { Vec3 } from "../src/shared/sim/movement";
import { dot } from "../src/shared/world/brush";
import { VisibleFace, visibleFaces } from "../src/shared/world/csg";
import { World } from "../src/shared/world/world";

function area(points: readonly Vec3[]): number
{
	let x = 0, y = 0, z = 0;
	for (let i = 0; i < points.length; i++)
	{
		const a = points[i]!, b = points[(i + 1) % points.length]!;
		x += a.y * b.z - a.z * b.y;
		y += a.z * b.x - a.x * b.z;
		z += a.x * b.y - a.y * b.x;
	}
	return Math.hypot(x, y, z) / 2;
}

const total = (faces: readonly VisibleFace[]) => faces.reduce((sum, f) => sum + f.pieces.reduce((s, p) => s + area(p), 0), 0);
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: { x: x0, y: y0, z: z0 }, max: { x: x1, y: y1, z: z1 } });

describe("visible faces", () =>
{
	it("drops the faces where two boxes touch", () =>
	{
		const world = World.fromBoxes([box(0, 0, 0, 2, 2, 2), box(2, 0, 0, 4, 2, 2)]);
		// The union is a 4 x 2 x 2 box.
		expect(total(visibleFaces(world, () => true))).toBeCloseTo(2 * (8 + 8 + 4), 6);
	});

	it("keeps one of two overlapping faces on the same plane, and drops what's buried", () =>
	{
		const world = World.fromBoxes([box(0, 0, 0, 2, 2, 2), box(1, 0, 0, 3, 2, 2)]);
		expect(total(visibleFaces(world, () => true))).toBeCloseTo(2 * (6 + 6 + 4), 6);
	});

	it("lets brushes that don't hide anything (player clip) be seen through", () =>
	{
		const world = World.fromBoxes([box(0, 0, 0, 2, 2, 2), box(2, 0, 0, 4, 2, 2)]);
		expect(total(visibleFaces(world, () => false))).toBeCloseTo(2 * 24, 6);
	});

	it("leaves no two pieces of DM1 on top of each other", () =>
	{
		const arena = loadMap(readFileSync(join(__dirname, "fixtures/quake/DM1.MAP"), "utf8"), "dm1");
		const faces = visibleFaces(arena.world, hidesFaces);
		const all = arena.world.brushes.reduce((n, b) => n + b.faces.length, 0);
		expect(faces.length).toBeLessThan(all);
		expect(overlapsIn(faces)).toBe(0);
		// Drawn unclipped, DM1 does have them (that's the z-fighting).
		expect(overlapsIn(visibleFaces(arena.world, () => false))).toBeGreaterThan(0);
	});

	it("clips a big map quickly enough to do on load", () =>
	{
		const arena = loadMap(readFileSync(join(__dirname, "fixtures/quake/E1M1.MAP"), "utf8"), "e1m1");
		const start = performance.now();
		visibleFaces(arena.world, hidesFaces);
		expect(performance.now() - start).toBeLessThan(1000);
	});
});

/** Pairs of pieces on the same plane, facing the same way, that overlap: those would z-fight. */
function overlapsIn(faces: readonly VisibleFace[]): number
{
	const groups = new Map<string, Vec3[][]>();
	for (const { face, pieces } of faces)
	{
		const n = face.plane.normal;
		const key = [n.x, n.y, n.z, face.plane.dist].map((v) => v.toFixed(4)).join(",");
		groups.set(key, [...groups.get(key) ?? [], ...pieces]);
	}
	let overlaps = 0;
	for (const [key, pieces] of groups)
	{
		const [nx, ny, nz] = key.split(",").map(Number) as [number, number, number];
		const normal = { x: nx, y: ny, z: nz };
		for (let i = 0; i < pieces.length; i++)
			for (let j = i + 1; j < pieces.length; j++)
				if (overlapArea(pieces[i]!, pieces[j]!, normal) > 1e-4)
					overlaps++;
	}
	return overlaps;
}

/** Area shared by two convex polygons on the same plane: clip one by the other's edges. */
function overlapArea(a: Vec3[], b: Vec3[], normal: Vec3): number
{
	let clipped = a;
	for (let i = 0; i < b.length && clipped.length >= 3; i++)
	{
		const p = b[i]!, q = b[(i + 1) % b.length]!;
		const edge = { x: q.x - p.x, y: q.y - p.y, z: q.z - p.z };
		// Inward normal of the edge, in the plane (b is counter-clockwise seen from the front).
		const inward = { x: normal.y * edge.z - normal.z * edge.y, y: normal.z * edge.x - normal.x * edge.z, z: normal.x * edge.y - normal.y * edge.x };
		const keep: Vec3[] = [];
		const side = (v: Vec3) => dot(inward, { x: v.x - p.x, y: v.y - p.y, z: v.z - p.z });
		for (let k = 0; k < clipped.length; k++)
		{
			const u = clipped[k]!, v = clipped[(k + 1) % clipped.length]!;
			const su = side(u), sv = side(v);
			if (su >= 0)
				keep.push(u);
			if ((su >= 0) !== (sv >= 0))
			{
				const t = su / (su - sv);
				keep.push({ x: u.x + (v.x - u.x) * t, y: u.y + (v.y - u.y) * t, z: u.z + (v.z - u.z) * t });
			}
		}
		clipped = keep;
	}
	return clipped.length >= 3 ? area(clipped) : 0;
}
