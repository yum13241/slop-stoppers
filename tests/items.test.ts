import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { compileClasses } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { parseMapInfo } from "../src/shared/defs/mapinfo";
import { loadMap } from "../src/shared/game/arena";
import { actorsFgd } from "../src/shared/game/fgd";
import { parseModelDef } from "../src/shared/defs/modeldef";
import { GameData, loadGameData, makeGameData } from "../src/shared/game/gamedata";
import { absorb, mapItems, pickUp, Taker } from "../src/shared/game/items";
import { PlayerSim } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { NetInput, ServerMessage } from "../src/shared/net/protocol";
import { joinSpawned } from "./spawn";
import { SimRandom } from "../src/shared/sim/random";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS, WeaponUser } from "../src/shared/sim/weapons";

const SOURCE = `
Actor Shells : Ammo
{
	Inventory.Amount 4
	Inventory.MaxAmount 50
	Ammo.BackpackAmount 8
}
Actor Cells : Ammo
{
	Inventory.MaxAmount 300
	Ammo.BackpackAmount 20
}
Actor Stim : Health
{
	Inventory.Amount 10
}
Actor Sphere : Health
{
	+INVENTORY.ALWAYSPICKUP
	Inventory.Amount 100
	Inventory.MaxAmount 200
}
Actor Green : BasicArmorPickup
{
	Armor.SaveAmount 100
	Armor.SavePercent 33.335
}
Actor Blue : BasicArmorPickup
{
	Armor.SaveAmount 200
	Armor.SavePercent 50
}
Actor Helmet : BasicArmorBonus
{
	+INVENTORY.ALWAYSPICKUP
	Armor.SaveAmount 1
	Armor.MaxSaveAmount 200
	Armor.SavePercent 33.335
}
Actor Pack : BackpackItem {}
Actor Marine : PlayerPawn {}
`;
const classes = compileClasses(parseDecorate(SOURCE, "items.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
	knownActions: KNOWN_WEAPON_ACTIONS,
	constants: WEAPON_CONSTANTS,
}).classes;

/** One item of each class, at the origin. */
const item = (name: string) => mapItems({ things: [{ classname: name, x: 0, y: 0, z: 0, yaw: 0, line: 1 }] } as never, classes)[0]!;
const taker = (health = 100): Taker => ({ health, maxHealth: 100, armor: { amount: 0, savePercent: 0 }, weapon: new WeaponUser(new SimRandom(1), classes) });

describe("pickup rules", () =>
{
	it("health fills to the player's max, or its own MaxAmount, and isn't taken when full", () =>
	{
		const hurt = taker(95);
		expect(pickUp(item("Stim"), hurt, classes)).toBe(true);
		expect(hurt.health).toBe(100);
		expect(pickUp(item("Stim"), hurt, classes)).toBe(false);
		// Overhealed past a stimpack's max: still not taken, and never lowered.
		const over = taker(150);
		expect(pickUp(item("Stim"), over, classes)).toBe(false);
		expect(over.health).toBe(150);
		expect(pickUp(item("Sphere"), over, classes)).toBe(true);
		expect(over.health).toBe(200);
		// ALWAYSPICKUP: taken even when it gives nothing.
		expect(pickUp(item("Sphere"), over, classes)).toBe(true);
	});

	it("armor replaces weaker armor; bonuses add up to their max and keep the armor's strength", () =>
	{
		const player = taker();
		expect(pickUp(item("Green"), player, classes)).toBe(true);
		expect(player.armor.amount).toBe(100);
		expect(player.armor.savePercent).toBeCloseTo(0.33335);
		expect(pickUp(item("Green"), player, classes)).toBe(false);
		expect(pickUp(item("Blue"), player, classes)).toBe(true);
		expect(player.armor).toEqual({ amount: 200, savePercent: 0.5 });
		player.armor.amount = 150;
		expect(pickUp(item("Green"), player, classes)).toBe(false);
		expect(pickUp(item("Helmet"), player, classes)).toBe(true);
		expect(player.armor).toEqual({ amount: 151, savePercent: 0.5 });
		// No armor: a bonus brings its own strength.
		const bare = taker();
		pickUp(item("Helmet"), bare, classes);
		expect(bare.armor.amount).toBe(1);
		expect(bare.armor.savePercent).toBeCloseTo(0.33335);
	});

	it("ammo and backpacks give up to MaxAmount, and aren't taken when it's all full", () =>
	{
		const player = taker();
		expect(pickUp(item("Shells"), player, classes)).toBe(true);
		expect(player.weapon.ammo.get("shells")).toBe(4);
		expect(pickUp(item("Pack"), player, classes)).toBe(true);
		expect(player.weapon.ammo.get("shells")).toBe(12);
		expect(player.weapon.ammo.get("cells")).toBe(20);
		player.weapon.giveAmmo("Shells", 1000);
		player.weapon.giveAmmo("Cells", 1000);
		expect(pickUp(item("Shells"), player, classes)).toBe(false);
		expect(pickUp(item("Pack"), player, classes)).toBe(false);
	});

	it("absorbs damage Doom's way, rounding down, until the armor runs out", () =>
	{
		const armor = { amount: 100, savePercent: 0.33335 };
		expect(absorb(armor, 20)).toBe(14);
		expect(armor.amount).toBe(94);
		const thin = { amount: 3, savePercent: 0.5 };
		expect(absorb(thin, 20)).toBe(17);
		expect(thin).toEqual({ amount: 0, savePercent: 0 });
		expect(absorb(thin, 20)).toBe(20);
	});

	it("only places item classes, and says why not", () =>
	{
		const warnings: string[] = [];
		const things = ["Stim", "Nope", "Marine"].map((classname, i) => ({ classname, x: 0, y: 0, z: 0, yaw: 0, line: i + 1 }));
		const items = mapItems({ things } as never, classes, warnings);
		expect(items.map((i) => i.info.name)).toEqual(["Stim"]);
		expect(warnings).toEqual([
			"line 2: there's no class called 'Nope'; skipped",
			"line 3: 'Marine' can't be placed: it isn't an Inventory class",
		]);
	});
});

describe("items in a room", () =>
{
	let game: GameData;
	const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false };
	// A floor, a spawn, and items 2 m ahead (-Z) and 4 m ahead. Quake axes: y is our -z.
	const MAP = `{
"classname" "worldspawn"
{
( -512 -512 -16 ) ( -512 -511 -16 ) ( -512 -512 -15 ) floor 0 0 0 1 1
( -512 -512 -16 ) ( -512 -512 -15 ) ( -511 -512 -16 ) floor 0 0 0 1 1
( -512 -512 -16 ) ( -511 -512 -16 ) ( -512 -511 -16 ) floor 0 0 0 1 1
( 512 512 0 ) ( 512 513 0 ) ( 513 512 0 ) floor 0 0 0 1 1
( 512 512 0 ) ( 513 512 0 ) ( 512 512 1 ) floor 0 0 0 1 1
( 512 512 0 ) ( 512 512 1 ) ( 512 513 0 ) floor 0 0 0 1 1
}
}
{ "classname" "info_player_deathmatch" "origin" "0 0 24" }
{ "classname" "SS_ArmorLight" "origin" "0 64 40" }
{ "classname" "SS_HealthLarge" "origin" "0 128 0" }
`;

	beforeAll(async () =>
	{
		const root = join(__dirname, "fixtures/game");
		game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
	});

	it("drops items onto the floor, picks them up on touch, absorbs damage, and respawns them", () =>
	{
		const arena = loadMap(MAP, "test");
		// The armor was placed in mid-air; both end up on the floor (the trace stops a hair above it).
		expect(arena.things.map((t) => t.classname)).toEqual(["SS_ArmorLight", "SS_HealthLarge"]);
		for (const thing of arena.things)
			expect(thing.y).toBeCloseTo(0, 2);
		const server = new GameServer(game, arena, rules);
		expect(server.items.map((i) => i.info.name)).toEqual(["SS_ArmorLight", "SS_HealthLarge"]);
		const id = joinSpawned(server, "Runner");
		type Snap = Extract<ServerMessage, { t: "snap" }>;
		let seq = 0;
		const tic = (extra: Partial<NetInput> = {}): Snap =>
		{
			server.receive(id, { t: "input", inputs: [{ seq: seq++, forward: 0, side: 0, jump: false, yaw: 0, pitch: 0, fire: false, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: server.tick, ...extra }] });
			server.step();
			return server.snapshotFor(id) as Snap;
		};
		const player = (server as unknown as { players: Map<number, { health: number; sim: PlayerSim }> }).players.get(id)!;

		// Full health: the armor is taken, the health pack is walked over.
		const events: string[] = [];
		let snap: Snap | null = null;
		for (let i = 0; i < 60 && player.sim.mover.position.z > -4.5; i++)
		{
			snap = tic({ forward: 1 });
			events.push(...snap.events.filter((e) => e.e === "pickup").map((e) => server.items[(e as { item: number }).item]!.info.name));
		}
		expect(events).toEqual(["SS_ArmorLight"]);
		expect(snap!.you.armor).toBe(100);
		expect(snap!.taken).toEqual([0]);

		// Hurt, then back over the health pack.
		player.health = 50;
		for (let i = 0; i < 60 && player.sim.mover.position.z < -3.5; i++)
			snap = tic({ forward: -1 });
		expect(player.health).toBe(75);
		expect(snap!.taken.sort()).toEqual([0, 1]);

		// 30 s later, both are back.
		for (let i = 0; i < 30 * 35; i++)
			server.step();
		expect((server.snapshotFor(id) as Snap).taken).toEqual([]);
	});

});

describe("TrenchBroom's Actors.fgd", () =>
{
	it("gives each item its size, what it does, and its MODELDEF model", async () =>
	{
		const root = join(__dirname, "fixtures/game");
		const game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
		const fgd = actorsFgd(game, parseModelDef(readFileSync(join(root, "modeldef.txt"), "utf8"), "modeldef.txt").models);
		expect(fgd).toContain('@PointClass size(-20 -20 0, 20 20 16) color(60 200 90) model({ "path": "models/pickups/crate-wide.glb", "scale": 19.2 }) = SS_ArmorLight : "Light Armor: 100 armor, absorbs 33.335%" [');
		expect(fgd).toContain('= SS_AmmoBox : "Ammo Box: ammo for every gun (24 SS_PistolRounds, ');
		expect(fgd).not.toContain("SS_1911");
	});
});

describe("player classes", () =>
{
	it("spawn with Player.MaxHealth", () =>
	{
		const own = compileClasses(parseDecorate("Actor Tank : PlayerPawn { Player.MaxHealth 150 }", "p.txt").flatMap((i) => (i.type === "class" ? [i.def] : []))).classes;
		const sim = new PlayerSim(makeGameData(own, parseMapInfo("", "m.txt")), { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false }, 1);
		expect(sim.maxHealth).toBe(150);
	});
});
