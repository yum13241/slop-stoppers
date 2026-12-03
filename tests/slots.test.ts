import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileClasses } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { parseMapInfo } from "../src/shared/defs/mapinfo";
import { loadMap } from "../src/shared/game/arena";
import { loadGameData, makeGameData } from "../src/shared/game/gamedata";
import { PlayerSim } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { cycleWeapon, pickWeapon, weaponSlots } from "../src/shared/game/slots";
import { joinSpawned } from "./spawn";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

const rangeArena = loadMap(readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8"), "range");

const compile = (source: string) =>
	compileClasses(parseDecorate(source, "test.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
		knownActions: KNOWN_WEAPON_ACTIONS,
		constants: WEAPON_CONSTANTS,
	});

/** Weapons that only need to exist: up, ready, never fire. */
const gun = (name: string, extra = "") => `
Actor ${name} : Weapon
{
	${extra}
	States
	{
		Select:
			TNT1 A 1 A_Raise
			Wait
		Deselect:
			TNT1 A 1 A_Lower
			Wait
		Ready:
			TNT1 A 1 A_WeaponReady
			Loop
		Fire:
			TNT1 A 1
			Goto Ready
	}
}`;

describe("Player.StartItem", () =>
{
	it("keeps the lines in order, with amounts defaulting to 1, and a child's own list replaces its parent's", () =>
	{
		const { classes } = compile(`
			Actor Shells : Ammo {}
			${gun("Pistol")}
			${gun("Shotgun")}
			Actor Base : PlayerPawn
			{
				Player.StartItem "Pistol"
				Player.StartItem "Shells", 20
			}
			Actor Heir : Base {}
			Actor Own : Base
			{
				Player.StartItem "Shotgun"
			}
		`);
		const items = (name: string) => classes.get(name)!.startItems.map((item) => [item.name, item.amount]);
		expect(items("base")).toEqual([["Pistol", 1], ["Shells", 20]]);
		expect(items("heir")).toEqual([["Pistol", 1], ["Shells", 20]]);
		expect(items("own")).toEqual([["Shotgun", 1]]);
	});

	it("checks the names, which can be classes defined later", () =>
	{
		expect(() => compile(`Actor P : PlayerPawn { Player.StartItem "Nope" }`)).toThrow(/test\.txt:1: Player\.StartItem: there's no class called 'Nope'/);
		expect(() => compile(`Actor P : PlayerPawn { Player.StartItem "Thing" }\nActor Thing {}`)).toThrow(/'Thing' isn't an inventory item/);
		expect(() => compile(`Actor P : PlayerPawn { Player.StartItem "Shells", -1 }\nActor Shells : Ammo {}`)).toThrow(/whole number/);
		const { warnings } = compile(`Actor P : PlayerPawn { Player.StartItem "Medkit" }\nActor Medkit : Health {}`);
		expect(warnings).toEqual([expect.stringMatching(/only weapons and ammo can be start items for now/)]);
	});
});

describe("weapon slots", () =>
{
	it("fills slots from Player.WeaponSlot, then adds SlotNumber weapons by SlotPriority, as GZDoom does", () =>
	{
		const { classes } = compile(`
			${gun("Fist", "Weapon.SlotNumber 1")}
			${gun("Chainsaw", "Weapon.SlotNumber 1\nWeapon.SlotPriority 0.5")}
			${gun("Shotgun", "Weapon.SlotNumber 3")}
			${gun("SuperShotgun", "Weapon.SlotNumber 3")}
			${gun("FirstInThree", "Weapon.SlotNumber 3\nWeapon.SlotPriority 0")}
			${gun("Plasma", "Weapon.SlotNumber 6")}
			${gun("BetterPlasma", "Weapon.SlotNumber 6")}
			Actor Better : Plasma replaces Plasma {}
			${gun("Nowhere")}
			Actor P : PlayerPawn
			{
				Player.WeaponSlot 1, "Fist", "Shotgun"
			}
			Actor Child : P
			{
				Player.WeaponSlot 0, "Nowhere"
			}
		`);
		const slots = weaponSlots(classes, classes.get("p")!);
		// The class's own list sits at 0 to 1 in priority; 0.5 lands in the middle of it, the default after.
		expect(slots[1]).toEqual(["Fist", "Chainsaw", "Shotgun"]);
		// Already placed by the class, so Shotgun's own SlotNumber 3 is ignored.
		expect(slots[3]).toEqual(["FirstInThree", "SuperShotgun"]);
		// Plasma is replaced, so only what replaces it (with its inherited slot) and BetterPlasma show up.
		expect(slots[6]).toEqual(["BetterPlasma", "Better"]);
		expect(slots[0]).toEqual([]);
		// A child keeps its parent's slots and changes only the ones it sets.
		const child = weaponSlots(classes, classes.get("child")!);
		expect(child[0]).toEqual(["Nowhere"]);
		expect(child[1]).toEqual(["Fist", "Chainsaw", "Shotgun"]);
	});

	it("rejects bad slots and non-weapons", () =>
	{
		expect(() => compile(`Actor P : PlayerPawn { Player.WeaponSlot 10, "X" }`)).toThrow(/between 0 and 9/);
		expect(() => compile(`Actor P : PlayerPawn { Player.WeaponSlot 2, "Shells" }\nActor Shells : Ammo {}`)).toThrow(/'Shells' isn't a weapon/);
	});

	it("picks with slot keys and the wheel like GZDoom", () =>
	{
		const slots = [[], ["Fist", "Chainsaw"], ["Pistol"], ["Shotgun", "SuperShotgun"], [], [], [], [], [], ["Zero"]];
		const all = () => true;
		// A slot key picks the last usable one first, then steps backward through the slot.
		expect(pickWeapon(slots, 3, "Pistol", all)).toBe("SuperShotgun");
		expect(pickWeapon(slots, 3, "SuperShotgun", all)).toBe("Shotgun");
		expect(pickWeapon(slots, 3, "Shotgun", all)).toBe("SuperShotgun");
		expect(pickWeapon(slots, 3, "Pistol", (w) => w !== "SuperShotgun")).toBe("Shotgun");
		expect(pickWeapon(slots, 4, "Pistol", all)).toBeNull();
		// The wheel goes slot by slot and wraps around, skipping what can't be used.
		expect(cycleWeapon(slots, "Chainsaw", 1, all)).toBe("Pistol");
		expect(cycleWeapon(slots, "Pistol", 1, (w) => w !== "Shotgun")).toBe("SuperShotgun");
		expect(cycleWeapon(slots, "Zero", 1, all)).toBe("Fist");
		expect(cycleWeapon(slots, "Fist", -1, all)).toBe("Zero");
		expect(cycleWeapon(slots, null, 1, all)).toBe("Fist");
	});
});

describe("game data", () =>
{
	const source = `
		Actor Shells : Ammo { Inventory.MaxAmount 50 }
		${gun("Pistol")}
		${gun("Shotgun", "Weapon.AmmoType \"Shells\"\nWeapon.AmmoUse 1")}
		Actor Walker : PlayerPawn
		{
			Player.StartItem "Shotgun"
			Player.StartItem "Pistol"
			Player.StartItem "Shells", 80
		}
		Actor Runner : Walker {}
	`;

	it("orders player classes by PlayerClasses and checks them", () =>
	{
		const { classes } = compile(source);
		const game = makeGameData(classes, parseMapInfo(`gameinfo { PlayerClasses = "Runner" AddPlayerClasses = "Walker" }`, "mapinfo.txt"));
		expect(game.playerClasses.map((info) => info.name)).toEqual(["Runner", "Walker"]);
		expect(() => makeGameData(classes, parseMapInfo(`gameinfo { PlayerClasses = "Pistol" }`, "mapinfo.txt"))).toThrow(/mapinfo\.txt:1: PlayerClasses: 'Pistol' isn't a PlayerPawn/);
		expect(() => makeGameData(classes, parseMapInfo(`gameinfo { PlayerClasses = "Nobody" }`, "mapinfo.txt"))).toThrow(/there's no class called 'Nobody'/);
		// Without PlayerClasses, every PlayerPawn class.
		expect(makeGameData(classes, parseMapInfo("", "mapinfo.txt")).playerClasses.map((info) => info.name)).toEqual(["Walker", "Runner"]);
	});

	it("spawns players with their start items, ammo capped at MaxAmount, holding the first weapon that has ammo", () =>
	{
		const { classes } = compile(source.replace('Player.StartItem "Shells", 80', ""));
		const game = makeGameData(classes, parseMapInfo("", "mapinfo.txt"));
		const sim = new PlayerSim(game, { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false }, 1);
		sim.spawn(0, 0, 0, 0);
		// No shells, so the shotgun (listed first) can't be picked.
		expect(sim.weapon.ready?.info.name).toBe("Pistol");

		const full = makeGameData(compile(source).classes, parseMapInfo("", "mapinfo.txt"));
		const armed = new PlayerSim(full, { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false }, 1);
		armed.spawn(0, 0, 0, 0);
		expect(armed.weapon.ready?.info.name).toBe("Shotgun");
		expect(armed.weapon.ammo.get("shells")).toBe(50);
	});

	it("loads a whole game: HybridMove first, the guns on keys 1 to 7, spawning with the first primary out", async () =>
	{
		const root = join(__dirname, "fixtures/game");
		const game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
		expect(game.warnings).toEqual([]);
		expect(game.playerClasses[0]!.name).toBe("SS_PlayerHybrid");
		const slots = weaponSlots(game.classes, game.playerClasses[0]!);
		expect(slots.slice(1, 8)).toEqual([["SS_1911"], ["SS_AKM"], ["SS_IZH43"], ["SS_MP40"], ["SS_FAMAS"], ["SS_SKS"], ["SS_AWM"]]);
		const server = new GameServer(game, rangeArena, { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false });
		joinSpawned(server, "Tester");
		const player = (server as unknown as { players: Map<number, { sim: PlayerSim }> }).players.get(1)!.sim;
		expect(player.weapon.ready?.info.name).toBe("SS_AKM");
		expect(player.weapon.weapons.size).toBe(7);
		expect(player.weapon.ammo.get("ss_shells")).toBe(40);
	});
});
