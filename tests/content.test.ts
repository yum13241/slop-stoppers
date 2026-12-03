// Checks on the game's own files in public/game: everything loads, and everything named exists.
// Nothing here depends on the numbers (damage, speeds, ammo, where things are on a map), so
// balancing and mapping never break it. The engine's exact behavior is tested on the frozen copy
// in tests/fixtures/game instead.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { findState } from "../src/shared/defs/compile";
import { parseModelDef } from "../src/shared/defs/modeldef";
import { parseSndInfo, resolveSound } from "../src/shared/defs/sndinfo";
import { loadMap } from "../src/shared/game/arena";
import { ACTORS_FGD } from "../src/shared/game/fgd";
import { GameData, loadGameData, mapPath } from "../src/shared/game/gamedata";
import { mapItems } from "../src/shared/game/items";
import { PlayerSim } from "../src/shared/game/player";
import { weaponSlots } from "../src/shared/game/slots";
import { SimRandom } from "../src/shared/sim/random";
import { someCall, WEAPON_BOTTOM, WEAPON_TOP, WeaponInput, WeaponUser } from "../src/shared/sim/weapons";
import { makeActorsFgd } from "../tools/make-fgd";

const root = join(__dirname, "../public/game");
const read = async (path: string) => readFileSync(join(root, path), "utf8");
const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 2, map: null, suicide: false };
let game: GameData;

beforeAll(async () =>
{
	game = await loadGameData(read);
});

/** Every weapon a player class can hold. */
function allWeapons(): string[]
{
	const names = new Set<string>();
	for (const player of game.playerClasses)
	{
		for (const slot of weaponSlots(game.classes, player))
			slot.forEach((name) => names.add(name));
	}
	return [...names];
}

describe("the game's files", () =>
{
	it("load DECORATE and MAPINFO with no warnings", () =>
	{
		expect(game.warnings).toEqual([]);
		expect(game.playerClasses.length).toBeGreaterThan(0);
	});

	it("give every player class a weapon to spawn with", () =>
	{
		for (const [index, player] of game.playerClasses.entries())
		{
			const sim = new PlayerSim(game, rules, 1);
			sim.moveClass = index;
			sim.spawn(0, 0, 0, 0);
			expect(sim.weapon.ready, player.name).not.toBeNull();
		}
	});

	it("have every gun raise, fire once it has ammo, and lower again", () =>
	{
		const idle: WeaponInput = { fire: false, altFire: false, zoom: false };
		const firing: WeaponInput = { fire: true, altFire: false, zoom: false };
		const names = allWeapons();
		expect(names.length).toBeGreaterThan(1);
		for (const name of names)
		{
			const info = game.classes.get(name.toLowerCase())!;
			for (const label of ["Select", "Deselect", "Ready", "Fire"])
				expect(findState(info, label), `${name} has no ${label}`).toBeDefined();
			const other = names.find((n) => n !== name)!;
			const user = new WeaponUser(new SimRandom(1), game.classes);
			for (const held of [name, other])
			{
				const weapon = user.give(held);
				const ammo = weapon.info.properties.get("weapon.ammotype")?.[0];
				if (ammo !== undefined)
					user.giveAmmo(String(ammo), 1000);
			}
			user.select(name);
			for (let tic = 0; tic < 350 && user.psprite.y !== WEAPON_TOP; tic++)
				user.tick(idle);
			expect(user.psprite.y, `${name} never came up`).toBe(WEAPON_TOP);

			let fired = false;
			for (let tic = 0; tic < 350 && !fired; tic++)
			{
				user.tick(firing);
				fired = user.events.splice(0).some((e) => e.type === "hitscan" || e.type === "melee");
			}
			expect(fired, `${name} never fired`).toBe(true);

			user.select(other);
			for (let tic = 0; tic < 700 && user.ready?.info.name !== other; tic++)
				user.tick(idle);
			expect(user.ready?.info.name, `${name} never switched to ${other}`).toBe(other);
			expect(user.psprite.y).toBeLessThan(WEAPON_BOTTOM);
		}
	});

	it("only play sounds that sndinfo.txt defines, from files that exist", () =>
	{
		const info = parseSndInfo(readFileSync(join(root, "sndinfo.txt"), "utf8"), "sndinfo.txt");
		expect(info.warnings).toEqual([]);
		for (const def of info.sounds.values())
		{
			if (def.file)
				expect(existsSync(join(root, "sounds", def.file)), def.file).toBe(true);
		}
		for (const actor of game.classes.values())
		{
			for (const state of actor.states)
			{
				someCall(actor, state.actions, (action) =>
				{
					const name = action.args[0];
					if (action.name.toLowerCase() === "a_startsound" && name?.kind === "string")
						expect(resolveSound(info, name.value, () => 0), `${actor.name} plays ${name.value}`).not.toBeNull();
					return false;
				});
			}
		}
		for (const actor of game.classes.values())
		{
			const sound = actor.properties.get("inventory.pickupsound")?.[0];
			if (sound !== undefined)
				expect(resolveSound(info, String(sound), () => 0), `${actor.name}'s PickupSound`).not.toBeNull();
		}
	});

	it("give MODELDEF blocks only to classes that exist, with model files that exist", () =>
	{
		const file = parseModelDef(readFileSync(join(root, "modeldef.txt"), "utf8"), "modeldef.txt");
		for (const def of file.models)
		{
			expect(game.classes.has(def.className.toLowerCase()), `MODELDEF names '${def.className}', which isn't a class`).toBe(true);
			for (const model of def.models.values())
			{
				const path = join(root, def.path, model);
				expect(existsSync(path), `${def.className}: ${path}`).toBe(true);
			}
		}
	});

	it("load every map in public/game/maps cleanly, with somewhere to spawn", () =>
	{
		const mapsDir = join(root, "maps");
		for (const name of readdirSync(mapsDir).filter((n) => n.endsWith(".map")))
		{
			const arena = loadMap(readFileSync(join(mapsDir, name), "utf8"), name);
			expect(arena.warnings, name).toEqual([]);
			expect(arena.world.brushes.length, name).toBeGreaterThan(0);
			expect(arena.spawns.length, name).toBeGreaterThan(0);
		}
	});

	it("list only maps that exist in MAPINFO, with every thing on them an item we have", () =>
	{
		expect(game.mapInfo.maps.length).toBeGreaterThan(0);
		for (const map of game.mapInfo.maps)
		{
			const file = join(root, mapPath(map.lump));
			expect(existsSync(file), `${map.lump}: ${file}`).toBe(true);
			const warnings: string[] = [];
			mapItems(loadMap(readFileSync(file, "utf8"), map.lump), game.classes, warnings);
			expect(warnings, map.lump).toEqual([]);
		}
	});

	it("keep Actors.fgd in step with DECORATE (npm run dev or npm run fgd rewrites it)", async () =>
	{
		const project = join(__dirname, "..");
		expect(readFileSync(join(project, ACTORS_FGD), "utf8")).toBe(await makeActorsFgd(project));
	});

});
