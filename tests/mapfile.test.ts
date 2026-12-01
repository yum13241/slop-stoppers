import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fromQuake, isHidden, isLiquid, loadMap, rangeArena } from "../src/shared/game/arena";
import { parseMap } from "../src/shared/world/mapfile";

const dir = join(__dirname, "fixtures/quake");
const maps = readdirSync(dir).filter((name) => name.endsWith(".MAP"));

describe(".map files", () =>
{
	it("parses every fixture, and every brush in them has an inside", () =>
	{
		expect(maps.length).toBeGreaterThan(20);
		for (const name of maps)
		{
			const text = readFileSync(join(dir, name), "utf8");
			const parsed = parseMap(text);
			expect(parsed.entities[0]!.properties.get("classname")).toBe("worldspawn");
			const arena = loadMap(text, name);
			expect(arena.warnings.filter((w) => !w.includes("spawn")), name).toEqual([]);
			const brushes = parsed.entities.filter((e) => !e.properties.get("classname")!.startsWith("trigger_")).reduce((n, e) => n + e.brushes.length, 0);
			expect(arena.world.brushes.length + arena.decor.length, name).toBe(brushes);
		}
	});

	it("reads DM1's spawns, items and liquids", () =>
	{
		const text = readFileSync(join(dir, "DM1.MAP"), "utf8");
		const parsed = parseMap(text);
		const count = (classname: string) => parsed.entities.filter((e) => e.properties.get("classname") === classname).length;
		expect(count("info_player_deathmatch")).toBe(7);
		expect(count("item_health")).toBe(11);
		expect(count("light")).toBe(57);
	});

	it("reads Valve 220 faces (TrenchBroom) and quoted texture names, and skips Quake 3 patches", () =>
	{
		const text = `// Game: Slop Stoppers
// Format: Valve
{
"classname" "worldspawn"
"mapversion" "220"
// brush 0
{
( -64 -64 -16 ) ( -64 -63 -16 ) ( -64 -64 -15 ) prototype/floor [ 0 -1 0 0 ] [ 0 0 -1 0 ] 0 1 1
( -64 -64 -16 ) ( -64 -64 -15 ) ( -63 -64 -16 ) prototype/floor [ 1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( -64 -64 -16 ) ( -63 -64 -16 ) ( -64 -63 -16 ) "prototype/floor dark" [ -1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 64 64 16 ) ( 64 65 16 ) ( 65 64 16 ) prototype/floor [ 1 0 0 0 ] [ 0 -1 0 0 ] 0 1 1
( 64 64 16 ) ( 65 64 16 ) ( 64 64 17 ) prototype/floor [ -1 0 0 0 ] [ 0 0 -1 0 ] 0 1 1
( 64 64 16 ) ( 64 64 17 ) ( 64 65 16 ) prototype/floor [ 0 1 0 0 ] [ 0 0 -1 0 ] 0 1 1
}
{
patchDef2
{
common/caulk
( 3 3 0 0 0 )
(
( ( 0 0 0 0 0 ) ( 0 1 0 0 0 ) ( 0 2 0 0 0 ) )
)
}
}
}
{
"classname" "info_player_deathmatch"
"origin" "0 0 40"
"angle" "90"
}
`;
		const parsed = parseMap(text);
		expect(parsed.entities).toHaveLength(2);
		expect(parsed.entities[0]!.brushes).toHaveLength(1);
		expect(parsed.entities[0]!.brushes[0]!.sides.map((s) => s.texture)).toContain("prototype/floor dark");
		expect(parsed.warnings).toHaveLength(1);

		const arena = loadMap(text, "test");
		expect(arena.world.brushes).toHaveLength(1);
		const bounds = arena.world.brushes[0]!.bounds;
		expect(bounds.min.x).toBeCloseTo(-2);
		expect(bounds.max.y).toBeCloseTo(0.5);
		// Dropped onto the top of the 16-unit-high block: Quake's angle 90 faces our -z, yaw 0.
		expect(arena.spawns[0]!.y).toBeCloseTo(0.5, 2);
		expect(arena.spawns[0]!.yaw).toBeCloseTo(0);
	});

	it("loads public/game/maps/range.map as the same range the game builds in", () =>
	{
		const map = loadMap(readFileSync(join(__dirname, "../public/game/maps/range.map"), "utf8"), "range");
		const built = rangeArena();
		expect(map.warnings).toEqual([]);
		const shape = (a: typeof built) => a.world.brushes.map((b) => ({ ...b.bounds, material: b.faces[0]!.material }));
		const round = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => typeof x === "number" ? Math.round(x * 1000) / 1000 : x));
		expect(round(shape(map))).toEqual(round(shape(built)));
		expect(round(map.spawns.map((s) => ({ ...s, yaw: Math.atan2(Math.sin(s.yaw), Math.cos(s.yaw)) }))))
			.toEqual(round(built.spawns.map((s) => ({ ...s, yaw: Math.atan2(Math.sin(s.yaw), Math.cos(s.yaw)) }))));
		expect(round(map.dummies)).toEqual(round(built.dummies));
	});

	it("knows TrenchBroom's special materials by name, in or out of a folder", () =>
	{
		for (const name of ["special/clip", "special/sky", "special/trigger", "sky1", "clip", "SPECIAL/SKIP"])
			expect(isHidden(name), name).toBe(true);
		for (const name of ["range/floor", "prototype/skyline-wall", "prototype/clip"])
			expect(isHidden(name), name).toBe(false);
		expect(isLiquid("liquid/water")).toBe(true);
		expect(isLiquid("*lava1")).toBe(true);
		expect(isLiquid("range/floor")).toBe(false);
	});

	it("turns Quake's axes into ours without mirroring anything", () =>
	{
		expect(fromQuake({ x: 32, y: 64, z: 96 })).toEqual({ x: 1, y: 3, z: -2 });
	});

	it("says where a broken file is broken", () =>
	{
		expect(() => parseMap(`{\n"classname" "worldspawn"\n{\n( 0 0 0 ) ( 1 0 0 ) oops\n}\n}`)).toThrow(/line 4/);
	});
});
