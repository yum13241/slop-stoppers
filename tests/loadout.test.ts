import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileClasses } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { parseMapInfo } from "../src/shared/defs/mapinfo";
import { loadMap } from "../src/shared/game/arena";
import { makeGameData } from "../src/shared/game/gamedata";
import { choosePrimary, loadoutPrimaries } from "../src/shared/game/loadout";
import { PlayerSim } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";
import { joinSpawned } from "./spawn";

const gun = (name: string, properties: string) => `
Actor ${name} : Weapon
{
	${properties.trim().split("\n").join("\n\t")}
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

const SOURCE = `
Actor Bullets : Ammo
{
	Inventory.MaxAmount 100
}
Actor Shells : Ammo
{
	Inventory.MaxAmount 30
}
Actor Grenades : Ammo
{
	Inventory.MaxAmount 5
}
${gun("Pistol", `
Weapon.Slot Sidearm
Weapon.SlotNumber 1
Weapon.AmmoType "Bullets"`)}
${gun("Shotgun", `
Weapon.Slot Primary
Weapon.SlotNumber 3
Weapon.AmmoType "Shells"
Weapon.AmmoGive 50
Weapon.AmmoType2 "Grenades"
Weapon.AmmoGive2 2`)}
${gun("Rifle", `
Weapon.Slot Primary
Weapon.SlotNumber 2
Weapon.AmmoType "Bullets"
Weapon.AmmoGive 60`)}
${gun("Unlisted", `
Weapon.Slot Primary
Weapon.AmmoType "Bullets"`)}
Actor Marine : PlayerPawn
{
	Player.StartItem "Pistol"
	Player.StartItem "Bullets", 20
}
`;

const classes = compileClasses(parseDecorate(SOURCE, "test.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
	knownActions: KNOWN_WEAPON_ACTIONS,
	constants: WEAPON_CONSTANTS,
}).classes;
const game = makeGameData(classes, parseMapInfo("", "mapinfo.txt"));
const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false };

describe("loadouts", () =>
{
	it("offers the slotted guns marked Weapon.Slot Primary, in slot order", () =>
	{
		const offered = loadoutPrimaries(game, game.playerClasses[0]!);
		// Not the sidearm, and not a primary with no slot.
		expect(offered.map((info) => info.name)).toEqual(["Rifle", "Shotgun"]);
		expect(choosePrimary(offered, "shotgun")!.name).toBe("Shotgun");
		expect(choosePrimary(offered, "Pistol")!.name).toBe("Rifle");
		expect(choosePrimary(offered, null)!.name).toBe("Rifle");
		expect(choosePrimary([], "Rifle")).toBeNull();
	});

	it("spawns with the start items plus the primary and its AmmoGive, holding the primary", () =>
	{
		const sim = new PlayerSim(game, rules, 1);
		sim.spawn(0, 0, 0, 0, "Shotgun");
		expect([...sim.weapon.weapons.keys()].sort()).toEqual(["pistol", "shotgun"]);
		expect(sim.weapon.pending?.info.name ?? sim.weapon.ready?.info.name).toBe("Shotgun");
		// AmmoGive is capped at MaxAmount; AmmoGive2 goes to AmmoType2.
		expect(sim.weapon.ammo.get("shells")).toBe(30);
		expect(sim.weapon.ammo.get("grenades")).toBe(2);
		expect(sim.weapon.ammo.get("bullets")).toBe(20);

		// The next life starts over: the old primary is gone, and ammo shared with the sidearm adds up.
		sim.spawn(0, 0, 0, 0, "Rifle");
		expect([...sim.weapon.weapons.keys()].sort()).toEqual(["pistol", "rifle"]);
		expect(sim.weapon.ammo.get("bullets")).toBe(80);
		expect(sim.weapon.ammo.get("shells") ?? 0).toBe(0);
	});

	it("takes the pick from hello, and a loadout message changes the next life", () =>
	{
		const map = readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8");
		const server = new GameServer(game, loadMap(map, "range"), rules);
		const id = joinSpawned(server, "Picky", "Shotgun");
		type Internals = { players: Map<number, { sim: PlayerSim; health: number }> };
		const player = (server as unknown as Internals).players.get(id)!;
		expect(player.sim.weapon.weapons.has("shotgun")).toBe(true);

		server.receive(id, { t: "loadout", primary: "Rifle" });
		// Still the shotgun until the next life.
		expect(player.sim.weapon.weapons.has("rifle")).toBe(false);
		player.health = 0;
		player.sim.alive = false;
		(server as unknown as { players: Map<number, { respawnAt: number }> }).players.get(id)!.respawnAt = 0;
		for (let seq = 0; seq < 3; seq++)
		{
			server.receive(id, { t: "input", inputs: [{ seq, forward: 0, side: 0, jump: seq === 1, yaw: 0, pitch: 0, fire: false, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: server.tick }] });
			server.step();
		}
		expect(player.sim.alive).toBe(true);
		expect([...player.sim.weapon.weapons.keys()].sort()).toEqual(["pistol", "rifle"]);
	});
});
