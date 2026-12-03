import { describe, expect, it } from "vitest";
import { compileClasses } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { parseMapInfo } from "../src/shared/defs/mapinfo";
import { measureGun, playerWeapons, repeatingPattern } from "../src/shared/game/firerate";
import { makeGameData } from "../src/shared/game/gamedata";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

const SOURCE = `
Actor Rounds : Ammo
{
	Inventory.MaxAmount 50
}
Actor Gun : Weapon
{
	Weapon.AmmoType "Rounds"
	Weapon.SlotNumber 2
	Weapon.Falloff 10, 20, 0.5
	States
	{
		Select:
			GUN A 1 A_Raise
			Wait
		Deselect:
			GUN A 1 A_Lower
			Wait
		Ready:
			GUN A 1 A_WeaponReady
			Loop
		Fire:
			GUN B 2 A_FireBullets(0, 0, 1, 10)
			GUN C 1 A_ReFire
			Goto Ready
	}
}
Actor Marine : PlayerPawn
{
	Player.StartItem "Gun"
}
`;
const classes = compileClasses(parseDecorate(SOURCE, "test.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
	knownActions: KNOWN_WEAPON_ACTIONS,
	constants: WEAPON_CONSTANTS,
}).classes;
const game = makeGameData(classes, parseMapInfo("", "mapinfo.txt"));

describe("firerate", () =>
{
	it("measures held and tapped fire from the states, and the time to kill", () =>
	{
		expect(playerWeapons(game).map((info) => info.name)).toEqual(["Gun"]);
		const report = measureGun(game, classes.get("gun")!, [0, 20], { health: 100, armor: 0, savePercent: 0 });
		// Held, A_ReFire jumps the moment its frame is entered; tapped, its tic passes first.
		expect(report.held.pattern).toEqual([2]);
		expect(report.held.rpm).toBeCloseTo(1050);
		expect(report.tapped.pattern).toEqual([3]);
		// 10 shots, 2 tics apart; at 20 m the falloff halves the damage, so 20.
		expect(report.kills[0]).toEqual({ shots: 10, seconds: 18 / 35 });
		expect(report.kills[1]).toEqual({ shots: 20, seconds: 38 / 35 });
	});

	it("takes armor's share like the server", () =>
	{
		const report = measureGun(game, classes.get("gun")!, [0], { health: 100, armor: 100, savePercent: 50 });
		// Each 10-damage shot: 5 to armor, 5 to health.
		expect(report.kills[0]!.shots).toBe(20);
	});

	it("finds the pattern gaps repeat with, allowing a different start", () =>
	{
		expect(repeatingPattern([4, 3, 4, 3, 4, 3])).toEqual({ pattern: [4, 3], repeats: true });
		expect(repeatingPattern([1, 2, 2, 2, 2])).toEqual({ pattern: [2], repeats: true });
		expect(repeatingPattern([3, 3, 12, 3, 3, 12, 3, 3])).toEqual({ pattern: [3, 3, 12], repeats: true });
		expect(repeatingPattern([1, 5, 2, 9]).repeats).toBe(false);
	});
});
