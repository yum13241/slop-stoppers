import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { SimRandom } from "../src/shared/sim/random";
import { DEFAULT_SWITCH_SPEED, KNOWN_WEAPON_ACTIONS, WEAPON_BOTTOM, WEAPON_CONSTANTS, WEAPON_TOP, WeaponEvent, WeaponInput, WeaponUser } from "../src/shared/sim/weapons";

let classes: Map<string, ClassInfo>;

beforeAll(async () =>
{
	const root = join(__dirname, "../public/game");
	const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
	classes = compileClasses(defs, { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS }).classes;
});

const idle: WeaponInput = { fire: false, altFire: false, zoom: false };
const firing: WeaponInput = { fire: true, altFire: false, zoom: false };
const RAISE_TICS = (WEAPON_BOTTOM - WEAPON_TOP) / DEFAULT_SWITCH_SPEED;

function armed(...weapons: string[]): WeaponUser
{
	const user = new WeaponUser(new SimRandom(1), classes);
	for (const name of weapons)
	{
		const held = user.give(name);
		user.giveAmmo(String(held.info.properties.get("weapon.ammotype")![0]), 999);
	}
	user.select(weapons[0]!);
	for (let i = 0; i < RAISE_TICS + 2; i++)
		user.tick(idle);
	user.events.length = 0;
	return user;
}

function run(user: WeaponUser, input: WeaponInput, tics: number): WeaponEvent[]
{
	for (let i = 0; i < tics; i++)
		user.tick(input);
	return user.events.splice(0);
}

const hitscans = (events: WeaponEvent[]) => events.filter((e): e is Extract<WeaponEvent, { type: "hitscan" }> => e.type === "hitscan");

describe("weapon sim", () =>
{
	it("raises in 8 steps at the default switch speed (the first runs on entering Select)", () =>
	{
		const user = new WeaponUser(new SimRandom(1), classes);
		user.give("SS_1911");
		user.select("SS_1911");
		run(user, idle, RAISE_TICS - 2);
		expect(user.psprite.y).toBeGreaterThan(WEAPON_TOP);
		run(user, idle, 1);
		expect(user.psprite.y).toBe(WEAPON_TOP);
	});

	it("makes the first M1984 shot exact and spreads the follow-ups by up to 3 degrees", () =>
	{
		const user = armed("SS_1911");
		const shots = hitscans(run(user, firing, 60));
		expect(shots.length).toBeGreaterThan(4);
		expect(shots[0]!.bullets[0]).toEqual({ yaw: 0, pitch: 0 });
		const later = shots.slice(1).map((s) => s.bullets[0]!);
		expect(later.some((b) => b.yaw !== 0)).toBe(true);
		expect(later.every((b) => Math.abs(b.yaw) <= 3 && Math.abs(b.pitch) <= 1.5)).toBe(true);
	});

	it("fires the MP04 every 2 tics", () =>
	{
		const user = armed("SS_MP40");
		expect(hitscans(run(user, firing, 35)).length).toBeGreaterThanOrEqual(16);
	});

	it("commits the K89 through its bolt: a switch waits until Ready", () =>
	{
		const user = armed("SS_AWM", "SS_1911");
		run(user, firing, 1);
		run(user, idle, 6);
		expect(user.ready!.unchambered).toBe(true);
		user.select("SS_1911");
		run(user, idle, 10);
		expect(user.ready!.info.name).toBe("SS_AWM");
		run(user, idle, 40);
		expect(user.ready!.info.name).toBe("SS_1911");
	});

	it("lets the Sawn-off switch away mid-cycle and owes the cycle when it comes back", () =>
	{
		const user = armed("SS_DoubleShotgun", "SS_1911");
		const shot = hitscans(run(user, firing, 3));
		expect(shot).toHaveLength(1);
		expect(shot[0]!.bullets).toHaveLength(20);
		run(user, idle, 10);
		user.select("SS_1911");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_1911");

		user.select("SS_DoubleShotgun");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_DoubleShotgun");
		expect(user.weapons.get("ss_doubleshotgun")!.unchambered).toBe(true);
		// Firing right away does nothing until the owed cycle finishes.
		expect(hitscans(run(user, firing, 3))).toHaveLength(0);
		run(user, idle, 30);
		expect(user.weapons.get("ss_doubleshotgun")!.unchambered).toBe(false);
		expect(hitscans(run(user, firing, 3))).toHaveLength(1);
	});

	it("zeroes K89 spread while zoomed", () =>
	{
		const user = armed("SS_AWM");
		run(user, { fire: false, altFire: true, zoom: false }, 1);
		run(user, idle, 10);
		expect(user.zoomFactor).toBe(2);
		// Fire twice so the second shot isn't the always-exact first shot.
		const shots = hitscans([...run(user, firing, 1), ...run(user, idle, 45), ...run(user, firing, 1)]);
		expect(shots).toHaveLength(2);
		expect(shots.every((s) => s.bullets[0]!.yaw === 0 && s.bullets[0]!.pitch === 0)).toBe(true);
	});

	it("stops firing when out of ammo", () =>
	{
		const user = armed("SS_AWM");
		user.ammo.set("ss_boltrounds", 1);
		expect(hitscans(run(user, firing, 120))).toHaveLength(1);
	});
});

describe("bobbing", () =>
{
	it("only bobs on tics where A_WeaponReady ran", () =>
	{
		const user = armed("SS_AK47");
		run(user, idle, 1);
		expect(user.bob).toBe(true);
		run(user, firing, 3);
		expect(user.bob).toBe(false);
	});
});
