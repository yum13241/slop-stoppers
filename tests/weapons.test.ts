import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { SimRandom } from "../src/shared/sim/random";
import { damageScale, DEFAULT_SWITCH_SPEED, KNOWN_WEAPON_ACTIONS, WEAPON_BOTTOM, WEAPON_CONSTANTS, WEAPON_TOP, WeaponEvent, WeaponInput, WeaponUser } from "../src/shared/sim/weapons";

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

	it("makes the first 1911 shot exact and spreads the follow-ups by up to 3 degrees", () =>
	{
		const user = armed("SS_1911");
		const shots = hitscans(run(user, firing, 60));
		expect(shots.length).toBeGreaterThan(4);
		expect(shots[0]!.bullets[0]).toMatchObject({ yaw: 0, pitch: 0, damage: 16 });
		const later = shots.slice(1).map((s) => s.bullets[0]!);
		expect(later.some((b) => b.yaw !== 0)).toBe(true);
		expect(later.every((b) => Math.abs(b.yaw) <= 3 && Math.abs(b.pitch) <= 1.5)).toBe(true);
	});

	it("fires the MP40 every 2 tics", () =>
	{
		const user = armed("SS_MP40");
		expect(hitscans(run(user, firing, 35)).length).toBeGreaterThanOrEqual(16);
	});

	it("commits the AWM through its bolt: a switch waits until Ready", () =>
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

	it("lets the IZH43 switch away mid-cycle and owes the cycle when it comes back", () =>
	{
		const user = armed("SS_IZH43", "SS_1911");
		const shot = hitscans(run(user, firing, 3));
		expect(shot).toHaveLength(1);
		expect(shot[0]!.bullets).toHaveLength(20);
		// Doom's roll, per pellet: every pellet is 5, 10 or 15, and they aren't all the same.
		const damages = shot[0]!.bullets.map((b) => b.damage);
		expect(damages.every((d) => [5, 10, 15].includes(d))).toBe(true);
		expect(new Set(damages).size).toBeGreaterThan(1);
		run(user, idle, 10);
		user.select("SS_1911");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_1911");

		user.select("SS_IZH43");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_IZH43");
		expect(user.weapons.get("ss_izh43")!.unchambered).toBe(true);
		// Firing right away does nothing until the owed cycle finishes.
		expect(hitscans(run(user, firing, 3))).toHaveLength(0);
		run(user, idle, 30);
		expect(user.weapons.get("ss_izh43")!.unchambered).toBe(false);
		expect(hitscans(run(user, firing, 3))).toHaveLength(1);
	});

	// A_ReFire jumps the moment its state is entered (as in Doom), so the last 6 tics only pass when
	// you let go: held, Doom 64 refires every 41 of its 30 Hz tics (1.37 s), which is 48 of ours.
	it("refires the IZH43 every 48 tics while held, Doom 64's 1.37 s", () =>
	{
		const user = armed("SS_IZH43");
		const shotTics: number[] = [];
		for (let tic = 0; tic < 200; tic++)
		{
			user.tick(firing);
			if (user.events.splice(0).some((e) => e.type === "hitscan"))
				shotTics.push(tic);
		}
		expect(shotTics.length).toBeGreaterThanOrEqual(3);
		expect(shotTics[1]! - shotTics[0]!).toBe(48);
		expect(shotTics[2]! - shotTics[1]!).toBe(48);
	});

	const altFiring: WeaponInput = { fire: false, altFire: true, zoom: false };

	it("alt-fires one barrel at a time, with a quick follow-up before reloading", () =>
	{
		const user = armed("SS_IZH43");
		const first = hitscans(run(user, altFiring, 1).concat(run(user, idle, 2)));
		expect(first).toHaveLength(1);
		expect(first[0]!.bullets).toHaveLength(10);
		expect(user.ready!.loaded).toBe(1);

		// The second barrel is ready again within about 16 tics, long before a reload would be.
		const second: number[] = [];
		for (let tic = 0; tic < 20 && second.length === 0; tic++)
		{
			user.tick(altFiring);
			if (hitscans(user.events.splice(0)).length > 0)
				second.push(tic);
		}
		expect(second).toHaveLength(1);
		expect(user.ready!.loaded).toBe(0);
	});

	it("reloads instead of firing a lone barrel on primary, one shell per empty barrel", () =>
	{
		const user = armed("SS_IZH43");
		const shells = () => user.ammo.get("ss_shells")!;
		const before = shells();
		run(user, altFiring, 1);
		run(user, idle, 20);
		expect(user.ready!.loaded).toBe(1);
		expect(hitscans(run(user, firing, 1))).toHaveLength(0);
		run(user, idle, 60);
		expect(user.ready!.loaded).toBe(2);
		expect(shells()).toBe(before - 1);

		// Both barrels again, so the next Fire is the full 20 pellets.
		const both = hitscans(run(user, firing, 3));
		expect(both).toHaveLength(1);
		expect(both[0]!.bullets).toHaveLength(20);
	});

	it("fires a lone barrel on primary when there are no shells to reload it with", () =>
	{
		const user = armed("SS_IZH43");
		user.ammo.set("ss_shells", 0);
		run(user, altFiring, 1);
		run(user, idle, 20);
		const lone = hitscans(run(user, firing, 3));
		expect(lone).toHaveLength(1);
		expect(lone[0]!.bullets).toHaveLength(10);
		expect(user.ready!.loaded).toBe(0);
	});

	it("sits empty with no shells instead of firing or reloading forever", () =>
	{
		const user = armed("SS_IZH43");
		user.ammo.set("ss_shells", 0);
		expect(hitscans(run(user, firing, 3))).toHaveLength(1);
		run(user, idle, 80);
		expect(user.ready!.loaded).toBe(0);
		expect(hitscans(run(user, firing, 30))).toHaveLength(0);
		user.giveAmmo("SS_Shells", 1);
		run(user, idle, 60);
		expect(user.ready!.loaded).toBe(1);
	});

	it("only counts refire for single-bullet weapons, and caps it", () =>
	{
		const shotgun = armed("SS_IZH43");
		run(shotgun, firing, 200);
		expect(shotgun.refire).toBe(0);

		const smg = armed("SS_MP40");
		smg.ammo.set("ss_smgrounds", 1e6);
		run(smg, firing, 700);
		expect(smg.refire).toBe(255);
	});

	it("zeroes AWM spread while zoomed", () =>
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

describe("damage over distance", () =>
{
	it("gives the AWM reverse falloff: no one-shot up close, one-shot from about 21 m, flat past 28", () =>
	{
		const awm = classes.get("ss_awm")!;
		const damage = (meters: number) => 75 * damageScale(awm, meters);
		expect(damage(5)).toBe(75);
		expect(damage(20)).toBeLessThan(100);
		expect(damage(22)).toBeGreaterThan(100);
		expect(damage(28)).toBeCloseTo(112.5);
		expect(damage(60)).toBeCloseTo(112.5);
	});

	it("still does ordinary falloff for guns with a fraction under 1", () =>
	{
		const mp40 = classes.get("ss_mp40")!;
		expect(damageScale(mp40, 5)).toBe(1);
		expect(damageScale(mp40, 20)).toBeCloseTo(0.675);
		expect(damageScale(mp40, 50)).toBeCloseTo(0.35);
	});
});

describe("hitscan range", () =>
{
	it("stops bullets at Doom's MISSILERANGE (2048 units, 64 m) unless told otherwise", () =>
	{
		const user = armed("SS_AWM");
		const shot = hitscans(run(user, firing, 2))[0]!;
		expect(shot.range).toBe(64);
	});
});

describe("bobbing", () =>
{
	it("only bobs on tics where A_WeaponReady ran", () =>
	{
		const user = armed("SS_AKM");
		run(user, idle, 1);
		expect(user.bob).toBe(true);
		run(user, firing, 3);
		expect(user.bob).toBe(false);
	});
});
