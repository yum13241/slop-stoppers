import { describe, expect, it } from "vitest";
import { loadMapInfo, parseMapInfo } from "../src/shared/defs/mapinfo";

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

	it("skips UZDoom blocks and properties it doesn't use yet, with warnings", () =>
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

	it("reads UZDoom's fake contrast options, halving the shades as UZDoom does", () =>
	{
		const info = parseMapInfo(`
			map plain { }
			map strong { vertwallshade = 32  horizwallshade = -17  smoothlighting }
			map even { evenlighting }
		`, "m.txt");
		const shade = (lump: string) => info.maps.find((map) => map.lump === lump)!.wallShade;
		expect(shade("plain")).toEqual({ horiz: -8, vert: 8 });
		expect(shade("strong")).toEqual({ horiz: -8, vert: 16 });
		expect(shade("even")).toEqual({ horiz: 0, vert: 0 });
		expect(info.warnings).toEqual([]);
		expect(() => parseMapInfo(`map m { vertwallshade = "a" }`, "m.txt")).toThrow(/vertwallshade takes one number/);
	});
});
