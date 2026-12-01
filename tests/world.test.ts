import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { loadMap } from "../src/shared/game/arena";
import { MoveInput, moveParams, PlayerMover, UNITS_PER_METER, Vec3 } from "../src/shared/sim/movement";
import { Brush, BrushSide, makeBrush, normalize } from "../src/shared/world/brush";
import { World } from "../src/shared/world/world";

let classes: Map<string, ClassInfo>;

beforeAll(async () =>
{
	const root = join(__dirname, "../public/game");
	const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
	classes = compileClasses(defs).classes;
});

const input = (partial: Partial<MoveInput>): MoveInput => ({ forward: 0, side: 0, jump: false, yaw: 0, ...partial });
const ZERO = { x: 0, y: 0, z: 0 };
const floor = { min: { x: -50, y: -1, z: -50 }, max: { x: 50, y: 0, z: 50 } };

function side(x: number, y: number, z: number, dist: number): BrushSide
{
	const normal = normalize({ x, y, z })!;
	return { plane: { normal, dist }, material: "test" };
}

/**
 * A ramp rising toward -z: wedge from z = 0 (height 0) to z = -length (height rise), 4 m wide.
 * The slope's normal leans toward +z, where you walk up from.
 */
function ramp(rise: number, length: number): Brush
{
	const n = normalize({ x: 0, y: length, z: rise })!;
	return makeBrush([
		{ plane: { normal: n, dist: 0 }, material: "test" },
		side(0, -1, 0, 0),
		side(0, 0, -1, length),
		side(1, 0, 0, 2),
		side(-1, 0, 0, 2),
	])!;
}

function mover(world: World, at: Vec3 = ZERO): PlayerMover
{
	const m = new PlayerMover(moveParams(classes.get("ss_playerhybrid")!));
	m.position.x = at.x;
	m.position.y = at.y;
	m.position.z = at.z;
	m.tick(input({}), world);
	return m;
}

describe("brushes", () =>
{
	it("builds a wedge's faces and bounds from its planes, and drops planes that don't touch it", () =>
	{
		const wedge = makeBrush([...ramp(1, 2).faces.map((f) => ({ plane: f.plane, material: f.material })), side(0, 1, 0, 50)])!;
		expect(wedge.faces).toHaveLength(5);
		expect(wedge.bounds.min).toEqual({ x: -2, y: 0, z: -2 });
		expect(wedge.bounds.max.y).toBeCloseTo(1);
		expect(wedge.bounds.max.z).toBeCloseTo(0);
	});

	it("rejects sides that enclose nothing", () =>
	{
		expect(makeBrush([side(1, 0, 0, 1), side(-1, 0, 0, -2), side(0, 1, 0, 1), side(0, -1, 0, 1), side(0, 0, 1, 1), side(0, 0, -1, 1)])).toBeNull();
	});

	it("winds every face counter-clockwise seen from outside", () =>
	{
		for (const face of ramp(1, 2).faces)
		{
			const [a, b, c] = face.points as [Vec3, Vec3, Vec3];
			const u = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z }, v = { x: c.x - a.x, y: c.y - a.y, z: c.z - a.z };
			const n = { x: u.y * v.z - u.z * v.y, y: u.z * v.x - u.x * v.z, z: u.x * v.y - u.y * v.x };
			expect(n.x * face.plane.normal.x + n.y * face.plane.normal.y + n.z * face.plane.normal.z).toBeGreaterThan(0);
		}
	});

	it("bevels a slanted brush so a box passing its top corner isn't stopped in mid-air", () =>
	{
		// A 45-degree wedge's peak edge runs along x at y = 2, z = -2. A box sliding along x right over
		// the peak clears it by 5 cm, but the slope and back planes grown by the box both still
		// contain it: only the flat bevel on top (y <= 2) says it's outside.
		const wedge = ramp(2, 2);
		expect(wedge.planes.length).toBeGreaterThan(wedge.faces.length);
		const mins = { x: -0.4, y: 0, z: -0.4 }, maxs = { x: 0.4, y: 1.7, z: 0.4 };
		const over = new World([wedge]).trace({ x: -4, y: 2.05, z: -2 }, { x: 4, y: 2.05, z: -2 }, mins, maxs);
		expect(over.fraction).toBe(1);
		const unbevelled = new World([{ ...wedge, planes: wedge.faces.map((f) => f.plane) }]);
		expect(unbevelled.trace({ x: -4, y: 2.05, z: -2 }, { x: 4, y: 2.05, z: -2 }, mins, maxs).fraction).toBeLessThan(1);
	});
});

describe("grid", () =>
{
	it("finds a brush from every cell it overlaps, not just the one its center is in (Doom's blockmap bug)", () =>
	{
		// A thin wall spanning many cells, its center far from where the ray crosses it.
		const world = World.fromBoxes([{ min: { x: -30, y: 0, z: -0.1 }, max: { x: 30, y: 3, z: 0.1 } }]);
		const hit = world.traceRay({ x: 27, y: 1, z: 5 }, { x: 0, y: 0, z: -1 }, 20);
		expect(hit.normal).not.toBeNull();
		expect(hit.fraction * 20).toBeCloseTo(4.9, 2);
	});

	it("walking the grid along a ray finds the same hits as checking every brush on the way", () =>
	{
		const arena = loadMap(readFileSync(join(__dirname, "fixtures/quake/DM1.MAP"), "utf8"), "dm1");
		let seed = 12345;
		const random = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
		const b = arena.world.brushes.map((brush) => brush.bounds);
		const lo = { x: Math.min(...b.map((x) => x.min.x)), y: Math.min(...b.map((x) => x.min.y)), z: Math.min(...b.map((x) => x.min.z)) };
		const hi = { x: Math.max(...b.map((x) => x.max.x)), y: Math.max(...b.map((x) => x.max.y)), z: Math.max(...b.map((x) => x.max.z)) };
		let hits = 0;
		for (let i = 0; i < 500; i++)
		{
			const origin = { x: lo.x + random() * (hi.x - lo.x), y: lo.y + random() * (hi.y - lo.y), z: lo.z + random() * (hi.z - lo.z) };
			const dir = normalize({ x: random() - 0.5, y: (random() - 0.5) * 0.5, z: random() - 0.5 })!;
			const range = 100;
			const walked = arena.world.traceRay(origin, dir, range);
			// trace() looks at every brush in the cells under the whole segment's bounds.
			const swept = arena.world.trace(origin, { x: origin.x + dir.x * range, y: origin.y + dir.y * range, z: origin.z + dir.z * range }, ZERO, ZERO);
			expect(walked.fraction).toBeCloseTo(swept.fraction, 6);
			if (walked.normal)
				hits++;
		}
		expect(hits).toBeGreaterThan(250);
	});
});

describe("slopes", () =>
{
	it("walks up a 30 degree ramp and stays on the ground going back down", () =>
	{
		// Rises 2.3 m over 4 m (30 degrees), starting at z = 0; the player starts in front of it.
		const world = new World([...World.fromBoxes([floor]).brushes, ramp(2.3, 4)]);
		const m = mover(world, { x: 0, y: 0, z: 2 });
		for (let i = 0; i < 35 && m.position.z > -3; i++)
			m.tick(input({ forward: 1 }), world);
		expect(m.position.z).toBeLessThan(-3);
		expect(m.position.y).toBeGreaterThan(1.5);
		expect(m.onGround).toBe(true);

		let airborne = 0;
		for (let i = 0; i < 35 && m.position.z < 1; i++)
		{
			m.tick(input({ forward: 1, yaw: Math.PI }), world);
			if (!m.onGround)
				airborne++;
		}
		expect(m.position.y).toBeCloseTo(0, 2);
		expect(airborne).toBe(0);
	});

	it("can't walk up a 60 degree slope, and slides back down it", () =>
	{
		const world = new World([...World.fromBoxes([floor]).brushes, ramp(4 * Math.tan(Math.PI / 3), 4)]);
		const m = mover(world, { x: 0, y: 0, z: 2 });
		for (let i = 0; i < 70; i++)
			m.tick(input({ forward: 1 }), world);
		expect(m.position.y).toBeLessThan(18 / UNITS_PER_METER);
	});
});

describe("Quake maps", () =>
{
	it("spawns on DM1's floors and can run around from every spawn without getting stuck", () =>
	{
		const arena = loadMap(readFileSync(join(__dirname, "fixtures/quake/DM1.MAP"), "utf8"), "dm1");
		expect(arena.spawns).toHaveLength(7);
		for (const spot of arena.spawns)
		{
			const m = mover(arena.world, spot);
			expect(m.onGround).toBe(true);
			expect(m.position.y).toBeCloseTo(spot.y, 3);
			const start = { ...m.position };
			for (let i = 0; i < 70; i++)
				m.tick(input({ forward: 1, side: i % 30 < 15 ? 1 : -1, jump: i % 20 === 0, yaw: spot.yaw + i * 0.03 }), arena.world);
			const trace = arena.world.trace(m.position, m.position, { x: -14 / 32, y: 0, z: -14 / 32 }, { x: 14 / 32, y: 56 / 32, z: 14 / 32 });
			expect(trace.startSolid).toBe(false);
			expect(Math.hypot(m.position.x - start.x, m.position.z - start.z)).toBeGreaterThan(1);
		}
	});
});
