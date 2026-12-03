import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadMapInfo, parseMapInfo } from "../src/shared/defs/mapinfo";
import { loadMap } from "../src/shared/game/arena";
import { loadGameData, mapPath } from "../src/shared/game/gamedata";
import { mapItems } from "../src/shared/game/items";

describe("MAPINFO", () =>
{
	it("reads gameinfo's player classes and map titles", () =>
	{
		const info = parseMapInfo(`
			gameinfo
			{
				PlayerClasses = "A", "B"
				AddPlayerClasses = "C"
			}
			map MAP01 "Entryway" { }
			map dm2 { }
			map MAP01 "Entryway, again" { }
		`, "mapinfo.txt");
		expect(info.playerClasses.map((entry) => entry.name)).toEqual(["A", "B", "C"]);
		// A second block for the same map replaces the first, where the first was.
		expect(info.maps.map((map) => [map.lump, map.title])).toEqual([["MAP01", "Entryway, again"], ["dm2", "dm2"]]);
		expect(info.warnings).toEqual([]);
	});

	it("skips GZDoom blocks and properties it doesn't use yet, with warnings", () =>
	{
		const info = parseMapInfo(`
			clearepisodes
			episode MAP01 { name = "Hell" key = "h" }
			skill hard { SpawnFilter = Hard  DamageFactor = 1.5 }
			DoomEdNums { 3004 = "ZombieMan" }
			gameinfo { PlayerClasses = "A"  TitleMusic = "D_INTRO" }
			map MAP01 "Entryway" { next = "MAP02"  sky1 = "SKY1", 0  nointermission }
		`, "mapinfo.txt");
		expect(info.playerClasses.map((entry) => entry.name)).toEqual(["A"]);
		expect(info.maps[0]!.properties.get("sky1")).toEqual(["SKY1", 0]);
		expect(info.maps[0]!.properties.get("nointermission")).toEqual([]);
		expect(info.warnings).toHaveLength(8);
		expect(info.warnings[0]).toMatch(/mapinfo\.txt:2: 'clearepisodes' isn't used yet/);
	});

	it("reports mistakes with a line", () =>
	{
		expect(() => parseMapInfo(`gameinfo\n{\n  PlayerClasses = 5\n}`, "m.txt")).toThrow(/m\.txt:3:3: PlayerClasses: expected class names/);
		expect(() => parseMapInfo(`\nmapp dm1 { }`, "m.txt")).toThrow(/m\.txt:2:1: unknown MAPINFO keyword 'mapp'/);
		expect(() => parseMapInfo(`map "my map" { }`, "m.txt")).toThrow(/only use letters, digits/);
		expect(() => parseMapInfo(`map dm1 "Place" {`, "m.txt")).toThrow(/missing its closing/);
	});

	it("follows includes, quoted or not, from the game folder", async () =>
	{
		const files: Record<string, string> = {
			"mapinfo.txt": `include "mapinfo/classes.txt"\ninclude mapinfo/maps.txt`,
			"mapinfo/classes.txt": `gameinfo { PlayerClasses = "A" }`,
			"mapinfo/maps.txt": `map dm1 "Place" { }`,
		};
		const info = await loadMapInfo("mapinfo.txt", async (path) =>
		{
			if (!(path in files))
				throw new Error(`no ${path}`);
			return files[path]!;
		});
		expect(info.playerClasses.map((entry) => entry.name)).toEqual(["A"]);
		expect(info.maps.map((map) => map.lump)).toEqual(["dm1"]);
		await expect(loadMapInfo("mapinfo.txt", async (path) => (path === "mapinfo.txt" ? `include "gone.txt"` : Promise.reject(new Error("no"))))).rejects.toThrow(/mapinfo\.txt:1: can't read included file 'gone\.txt'/);
	});

	it("lists only maps that exist and load, with every thing in them an item we have, so rooms can play every one", async () =>
	{
		const root = join(__dirname, "../public/game");
		const read = async (path: string) => readFileSync(join(root, path), "utf8");
		const info = await loadMapInfo("mapinfo.txt", read);
		const game = await loadGameData(read);
		expect(info.maps.length).toBeGreaterThan(0);
		for (const map of info.maps)
		{
			const file = join(root, mapPath(map.lump));
			expect(existsSync(file), `${map.lump}: ${file}`).toBe(true);
			const arena = loadMap(readFileSync(file, "utf8"), map.lump);
			expect(arena.warnings, map.lump).toEqual([]);
			const warnings: string[] = [];
			mapItems(arena, game.classes, warnings);
			expect(warnings, map.lump).toEqual([]);
		}
	});
});
