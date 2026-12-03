import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { SimRandom } from "../src/shared/sim/random";
import { damageScale, DEFAULT_SWITCH_SPEED, KNOWN_WEAPON_ACTIONS, WEAPON_BOTTOM, WEAPON_CONSTANTS, WEAPON_TOP, WeaponEvent, WeaponInput, WeaponUser } from "../src/shared/sim/weapons";

let classes: Map<string, ClassInfo>;

beforeAll(async () =>
{
	const root = join(__dirname, "fixtures/game");
	const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
	classes = compileClasses(defs, { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS }).classes;
});

const idle: WeaponInput = { fire: false, altFire: false, zoom: false };
const firing: WeaponInput = { fire: true, altFire: false, zoom: false };
const reloading: WeaponInput = { fire: false, altFire: false, zoom: false, reload: true };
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
		user.giveAmmo("SS_PistolRounds", 10);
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
		// Opening the bolt chambers the next round.
		expect(user.ready!.clip).toBe(1);
		user.select("SS_1911");
		run(user, idle, 10);
		expect(user.ready!.info.name).toBe("SS_AWM");
		run(user, idle, 40);
		expect(user.ready!.info.name).toBe("SS_1911");
	});

	it("lets the IZH43 switch away mid-cycle and owes the cycle when it comes back", () =>
	{
		const user = armed("SS_IZH43", "SS_1911");
		// Both barrels: one shot each, in the same tic.
		const shot = hitscans(run(user, firing, 3));
		expect(shot).toHaveLength(2);
		expect(shot.flatMap((s) => s.bullets)).toHaveLength(20);
		// Doom's roll, per pellet: every pellet is 5, 10 or 15, and they aren't all the same.
		const damages = shot.flatMap((s) => s.bullets).map((b) => b.damage);
		expect(damages.every((d) => [5, 10, 15].includes(d))).toBe(true);
		expect(new Set(damages).size).toBeGreaterThan(1);
		run(user, idle, 10);
		user.select("SS_1911");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_1911");

		user.select("SS_IZH43");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready!.info.name).toBe("SS_IZH43");
		expect(user.weapons.get("ss_izh43")!.clip).toBe(0);
		// Firing right away starts the owed reload instead of firing.
		expect(hitscans(run(user, firing, 3))).toHaveLength(0);
		run(user, idle, 40);
		expect(user.weapons.get("ss_izh43")!.clip).toBe(2);
		expect(hitscans(run(user, firing, 3))).toHaveLength(2);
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
		expect(user.ready!.clip).toBe(1);

		// The second barrel is ready again within about 16 tics, long before a reload would be.
		const second: number[] = [];
		for (let tic = 0; tic < 20 && second.length === 0; tic++)
		{
			user.tick(altFiring);
			if (hitscans(user.events.splice(0)).length > 0)
				second.push(tic);
		}
		expect(second).toHaveLength(1);
		expect(user.ready!.clip).toBe(0);
	});

	it("fires a lone barrel on primary too, then reloads both, one shell each", () =>
	{
		const user = armed("SS_IZH43");
		const shells = () => user.ammo.get("ss_shells")!;
		const before = shells();
		run(user, altFiring, 1);
		run(user, idle, 20);
		expect(user.ready!.clip).toBe(1);
		const lone = hitscans(run(user, firing, 3));
		expect(lone).toHaveLength(1);
		expect(lone[0]!.bullets).toHaveLength(10);
		run(user, idle, 60);
		expect(user.ready!.clip).toBe(2);
		expect(shells()).toBe(before - 2);
	});

	it("says which barrel each shot came from: right, then left, then both", () =>
	{
		const user = armed("SS_IZH43");
		const flashes = (events: WeaponEvent[]) => events.flatMap((e) => (e.type === "flash" ? [e.rounds] : []));
		expect(flashes(run(user, altFiring, 1).concat(run(user, idle, 20)))).toEqual([[1]]);
		expect(flashes(run(user, altFiring, 1).concat(run(user, idle, 60)))).toEqual([[0]]);
		expect(flashes(run(user, firing, 3))).toEqual([[1], [0]]);
	});

	it("reloads the empty barrel with the reload key, and ignores the key with both loaded", () =>
	{
		const user = armed("SS_IZH43");
		run(user, reloading, 1);
		run(user, idle, 3);
		expect(user.psprite.y).toBe(WEAPON_TOP);

		run(user, altFiring, 1);
		run(user, idle, 20);
		run(user, reloading, 1);
		run(user, idle, 3);
		expect(user.psprite.y).toBeGreaterThan(WEAPON_TOP);
		run(user, idle, 40);
		expect(user.ready!.clip).toBe(2);
	});

	it("sits empty with no shells instead of firing or reloading forever", () =>
	{
		const user = armed("SS_IZH43");
		user.ammo.set("ss_shells", 0);
		expect(hitscans(run(user, firing, 3))).toHaveLength(2);
		run(user, idle, 80);
		expect(user.ready!.clip).toBe(0);
		expect(hitscans(run(user, firing, 30))).toHaveLength(0);
		user.giveAmmo("SS_Shells", 1);
		run(user, idle, 60);
		expect(user.ready!.clip).toBe(1);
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

	it("unzooms the scoped guns as soon as they start lowering", () =>
	{
		for (const name of ["SS_AWM", "SS_SKS"])
		{
			const user = armed(name, "SS_1911");
			run(user, { fire: false, altFire: true, zoom: false }, 1);
			run(user, idle, 10);
			expect(user.zoomFactor, name).toBeGreaterThan(1);
			user.select("SS_1911");
			const events = run(user, idle, 1);
			expect(user.zoomFactor, name).toBe(1);
			expect(events, name).toContainEqual({ type: "zoom", factor: 1 });
			expect(user.psprite.y, name).toBeLessThan(WEAPON_BOTTOM);
		}
	});

	it("stops firing when out of ammo: the round in the chamber, then the one in reserve", () =>
	{
		const user = armed("SS_AWM");
		user.ammo.set("ss_boltrounds", 1);
		expect(hitscans(run(user, firing, 160))).toHaveLength(2);
		expect(user.ready!.clip).toBe(0);
		expect(user.psprite.y).toBe(WEAPON_TOP);
	});
});

// A tube-fed pump, for the RRWM features the game's own weapons don't use.
const PUMP = `
Actor Pump : Weapon
{
	Weapon.AmmoType "Shell"
	Weapon.AmmoUse 1
	Weapon.ClipCapacity 4
	States
	{
		Select:
			PUMP A 1 A_Raise
			Wait

		Deselect:
			PUMP A 1 A_Lower
			Wait

		Ready:
			PUMP A 1 A_WeaponReady
			Loop

		Fire:
			PUMP A 10 A_FireBullets(5, 5, 7, 5)
			Goto Ready

		Reload:
			PUMP R 0 A_CheckReloadDone
			PUMP R 5 A_ReloadOneRound
			PUMP R 1 A_WeaponReady
			Loop

		FireReload:
			PUMP B 10 A_FireBullets(5, 5, 7, 5)
			Goto Ready

		DryFire:
			PUMP C 4
			Goto Ready
	}
}

Actor ManualPump : Pump
{
	Weapon.ReloadMode RM_MANUAL
}

Actor AutoPump : Pump
{
	Weapon.ReloadMode RM_FULLAUTO
}
`;

function pump(name = "Pump", clip = 0, reserve = 10): WeaponUser
{
	const { classes: pumps, warnings } = compileClasses(parseDecorate(PUMP, "pump.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
		knownActions: KNOWN_WEAPON_ACTIONS,
		constants: WEAPON_CONSTANTS,
	});
	expect(warnings).toEqual([]);
	const user = new WeaponUser(new SimRandom(1), pumps);
	// These tests start with empty guns on purpose.
	user.selectEmpty = true;
	user.give(name).clip = clip;
	user.ammo.set("shell", reserve);
	user.select(name);
	run(user, idle, RAISE_TICS + 2);
	return user;
}

describe("action functions", () =>
{
	const SOURCE = `
Actor Rounds : Ammo {}

class Gun : Weapon
{
	Default
	{
		Weapon.AmmoType "Rounds";
		Weapon.AmmoUse 1;
	}

	action void A_Shot(int damage, double spread = 3)
	{
		A_FireBullets(spread, spread, -1, damage);
		A_JumpIf(damage > 50, "Big");
		A_WeaponOffset(0, 40);
	}

	action void A_Burst() { A_Shot(10.9); A_Shot(20, 0); }

	States
	{
		Select:
			GUN A 1 A_Raise();
			Wait;
		Deselect:
			GUN A 1 A_Lower();
			Wait;
		Ready:
			GUN A 1 A_WeaponReady();
			Loop;
		Fire:
			GUN A 5 A_Burst();
			GUN A 5 A_Shot(60);
			GUN A 5 A_WeaponOffset(0, 70);
			Goto Ready;
		Big:
			GUN B 5;
			Goto Ready;
	}
}
`;

	it("binds arguments and defaults, converts ints, and jumps from inside", () =>
	{
		const { classes: guns, warnings } = compileClasses(parseDecorate(SOURCE, "gun.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
			knownActions: KNOWN_WEAPON_ACTIONS,
			constants: WEAPON_CONSTANTS,
		});
		expect(warnings).toEqual([]);
		const user = new WeaponUser(new SimRandom(1), guns);
		user.give("Gun");
		user.giveAmmo("Rounds", 99);
		user.select("Gun");
		run(user, idle, RAISE_TICS + 2);
		user.events.length = 0;

		const shots = hitscans(run(user, firing, 1));
		// int damage truncates 10.9; the first takes the default spread, the second passes 0.
		expect(shots.map((s) => s.bullets[0]!.damage)).toEqual([10, 20]);
		expect(shots[0]!.bullets[0]!.yaw).not.toBe(0);
		expect(Math.abs(shots[1]!.bullets[0]!.yaw) + Math.abs(shots[1]!.bullets[0]!.pitch)).toBe(0);
		expect(user.psprite.y).toBe(40);

		// A_Shot(60) jumps to Big from inside the function, so its A_WeaponOffset never runs.
		run(user, idle, 5);
		expect(user.psprite.frame).toBe("B");
		expect(user.psprite.y).toBe(40);
	});

	it("ends the WM93's reload in Ready, after AltFire's single barrel too", () =>
	{
		const user = armed("SS_IZH43");
		run(user, { ...idle, altFire: true }, 1);
		run(user, idle, 15);
		run(user, reloading, 1);
		run(user, idle, 60);
		expect(user.ready!.clip).toBe(2);
		expect(user.ready!.sequence).toBe("none");
		// And the next reload is taken.
		run(user, { ...idle, altFire: true }, 1);
		run(user, idle, 15);
		run(user, reloading, 1);
		run(user, idle, 60);
		expect(user.ready!.clip).toBe(2);
	});

	it("does UZDoom's A_OverlayOffset and A_OverlayRotate on the weapon layer only, and ResolveState from a base class", () =>
	{
		const source = `
Actor Base : Weapon
{
	States
	{
		Fire:
			GUN A 1 A_OverlayRotate(PSP_WEAPON, 30)
			GUN A 1 A_OverlayRotate(0, 5, WOF_ADD)
			GUN A 1 A_OverlayRotate(PSP_FLASH, 90)
			GUN A 1 A_OverlayOffset(PSP_WEAPON, 4, 40)
			GUN A 1 A_OverlayOffset(PSP_WEAPON, 2, 0, WOF_ADD | WOF_KEEPY)
			GUN A 0 ResolveState("Ready")
			Wait
	}
}

Actor Gun : Base
{
	States
	{
		Select:
			GUN A 1 A_Raise
			Wait
		Ready:
			GUN B 1 A_WeaponReady
			Loop
	}
}
`;
		const { classes: guns, warnings } = compileClasses(parseDecorate(source, "gun.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
			knownActions: KNOWN_WEAPON_ACTIONS,
			constants: WEAPON_CONSTANTS,
		});
		expect(warnings).toEqual([]);
		const user = new WeaponUser(new SimRandom(1), guns);
		user.give("Gun");
		user.select("Gun");
		run(user, idle, RAISE_TICS + 2);
		const seen: number[][] = [];
		for (const input of [firing, idle, idle, idle, idle])
		{
			user.tick(input);
			seen.push([user.psprite.roll, user.psprite.x, user.psprite.y]);
		}
		// One frame per tic. The PSP_FLASH rotation does nothing; WOF_KEEPY keeps y.
		expect(seen).toEqual([[30, 0, 32], [35, 0, 32], [35, 0, 32], [35, 4, 40], [35, 6, 40]]);
		// Then the base class's ResolveState finds the child's Ready.
		user.tick(idle);
		expect(user.psprite.frame).toBe("B");
	});

	it("sets the whole pose with A_WeaponPose, resting what's left out, or adds to it with WOF_ADD", () =>
	{
		const source = `
class Gun : Weapon
{
	States
	{
		Select:
			GUN A 1 A_Raise();
			Wait;
		Ready:
			GUN A 1 A_WeaponReady();
			Loop;
		Fire:
			GUN A 2 A_WeaponPose(1, 40, 2, 3, 4, 5);
			GUN A 1 A_WeaponPose(z: -4, roll: 10, flags: WOF_ADD);
			GUN A 1 A_WeaponPose(pitch: 16);
			GUN A 1 A_WeaponPose();
			Goto Ready;
	}
}
`;
		const { classes: guns } = compileClasses(parseDecorate(source, "gun.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
			knownActions: KNOWN_WEAPON_ACTIONS,
			constants: WEAPON_CONSTANTS,
		});
		const user = new WeaponUser(new SimRandom(1), guns);
		user.give("Gun");
		user.select("Gun");
		run(user, idle, RAISE_TICS + 2);
		const poses: number[][] = [];
		for (const input of [firing, idle, idle, idle, idle])
		{
			user.tick(input);
			const { x, y, z, pitch, yaw, roll } = user.psprite;
			poses.push([x, y, z, pitch, yaw, roll]);
		}
		expect(poses).toEqual([
			[1, 40, 2, 3, 4, 5],
			[1, 40, 2, 3, 4, 5],
			[1, 40, -2, 3, 4, 15],
			[0, 32, 0, 16, 0, 0],
			[0, 32, 0, 0, 0, 0],
		]);
	});

	it("gives every frame its full tics, the first one of Fire too, as UZDoom does", () =>
	{
		const source = `
Actor Gun : Weapon
{
	States
	{
		Select:
			GUN A 1 A_Raise
			Wait
		Ready:
			GUN A 3 A_WeaponReady
			Loop
		Fire:
			GUN B 1 A_FireBullets(0, 0, 1, 5)
			GUN C 1
			GUN C 0 A_ReFire
			Goto Ready
	}
}
`;
		const { classes: guns } = compileClasses(parseDecorate(source, "gun.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
			knownActions: KNOWN_WEAPON_ACTIONS,
			constants: WEAPON_CONSTANTS,
		});
		const user = new WeaponUser(new SimRandom(1), guns);
		user.give("Gun");
		user.select("Gun");
		run(user, idle, RAISE_TICS + 2);
		// A_WeaponReady's permission lasts the whole 3-tic Ready frame, so fire is taken on any of them.
		run(user, idle, 1);
		const shots: number[] = [];
		for (let tic = 0; tic < 12; tic++)
		{
			if (hitscans(run(user, firing, 1)).length > 0)
				shots.push(tic);
		}
		// Held, it shoots on the first tic and every 2 tics after (1 + 1 + 0).
		expect(shots).toEqual([0, 2, 4, 6, 8, 10]);
	});

	it("jumps a number of states forward, DECORATE's way", () =>
	{
		const source = `
Actor Gun : Weapon
{
	States
	{
		Select:
			GUN A 1 A_Raise
			Wait
		Ready:
			GUN A 1 A_WeaponReady
			Loop
		Fire:
			GUN B 1 A_JumpIf(true, 2)
			GUN C 1
			GUN D 2 A_JumpIf(false, -2)
			GUN E 2 A_Jump(256, 0)
			Goto Ready
	}
}
`;
		const { classes: guns } = compileClasses(parseDecorate(source, "gun.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
			knownActions: KNOWN_WEAPON_ACTIONS,
			constants: WEAPON_CONSTANTS,
		});
		const user = new WeaponUser(new SimRandom(1), guns);
		user.give("Gun");
		user.select("Gun");
		run(user, idle, RAISE_TICS + 2);
		const frames: string[] = [];
		for (const input of [firing, idle, idle, idle, idle])
		{
			user.tick(input);
			frames.push(user.psprite.frame);
		}
		// B jumps straight past C to D, D's false condition stays, and a 0 jump goes nowhere.
		expect(frames).toEqual(["D", "D", "E", "E", "A"]);
	});

	it("fires the FAMAS's three-round burst through its A_FireRound", () =>
	{
		const user = armed("SS_FAMAS");
		const shots = hitscans(run(user, firing, 8));
		expect(shots.map((s) => s.bullets[0]!.damage)).toEqual([14, 14, 14]);
		expect(shots[0]!.bullets[0]).toMatchObject({ yaw: 0, pitch: 0 });
	});
});

describe("switching", () =>
{
	it("brings the same weapon back up when you pick it again while it's lowering", () =>
	{
		const user = armed("SS_SKS", "SS_AWM");
		user.select("SS_AWM");
		run(user, idle, 3);
		expect(user.pending?.info.name).toBe("SS_AWM");
		// Changed your mind halfway down (the scroll wheel going back).
		user.select("SS_SKS");
		run(user, idle, RAISE_TICS * 2 + 4);
		expect(user.ready?.info.name).toBe("SS_SKS");
		expect(user.pending).toBeNull();
		expect(user.psprite.y).toBe(WEAPON_TOP);
	});
});

describe("RRWM-style reloading", () =>
{
	it("loads a round at a time until full", () =>
	{
		const user = pump();
		run(user, reloading, 1);
		run(user, idle, 40);
		expect(user.ready!.clip).toBe(4);
		expect(user.ammo.get("shell")).toBe(6);
		expect(user.psprite.frame).toBe("A");
	});

	it("stops a round-by-round reload when reload is pressed again", () =>
	{
		const user = pump();
		run(user, reloading, 1);
		run(user, idle, 3);
		run(user, reloading, 1);
		run(user, idle, 30);
		expect(user.ready!.clip).toBeGreaterThan(0);
		expect(user.ready!.clip).toBeLessThan(4);
		expect(user.psprite.frame).toBe("A");
	});

	it("fires out of a round-by-round reload into FireReload", () =>
	{
		const user = pump();
		run(user, reloading, 1);
		// Held through the first round going in; it fires at the loop's A_WeaponReady.
		expect(hitscans(run(user, firing, 7))).toHaveLength(1);
		expect(user.psprite.frame).toBe("B");
		expect(user.ready!.sequence).toBe("none");
	});

	it("reloads when you press fire on an empty clip (RM_SEMIAUTO), but not while still holding it", () =>
	{
		const user = pump("Pump", 1);
		expect(hitscans(run(user, firing, 30))).toHaveLength(1);
		expect(user.psprite.frame).toBe("A");
		run(user, idle, 1);
		run(user, firing, 1);
		expect(user.psprite.frame).toBe("R");
	});

	it("dry-fires when there's nothing to reload with", () =>
	{
		const user = pump("Pump", 0, 0);
		run(user, firing, 1);
		expect(user.psprite.frame).toBe("C");
	});

	it("only reloads on the reload key in RM_MANUAL", () =>
	{
		const user = pump("ManualPump");
		run(user, firing, 1);
		expect(user.psprite.frame).toBe("C");
		run(user, idle, 6);
		run(user, reloading, 1);
		expect(user.psprite.frame).toBe("R");
	});

	it("reloads by itself after 10 tics in Ready with an empty clip (RM_FULLAUTO)", () =>
	{
		const user = pump("AutoPump");
		run(user, idle, 5);
		expect(user.psprite.frame).toBe("A");
		run(user, idle, 10);
		expect(user.psprite.frame).toBe("R");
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
	it("stops bullets at UZDoom's PLAYERMISSILERANGE (8192 units, 256 m) unless told otherwise", () =>
	{
		const user = armed("SS_AWM");
		const shot = hitscans(run(user, firing, 2))[0]!;
		expect(shot.range).toBe(256);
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

describe("sounds", () =>
{
	const sounds = (events: WeaponEvent[]) => events.filter((e): e is Extract<WeaponEvent, { type: "sound" }> => e.type === "sound");

	it("plays the IZH43's shot, then its reload: open, a shell per barrel, close", () =>
	{
		const user = armed("SS_IZH43");
		// Fire waits one tic (IZH43 A 1) before the shot.
		const played = sounds(run(user, firing, 2));
		expect(played).toEqual([{ type: "sound", name: "weapons/izh43/fire", channel: 1, flags: 8192, volume: 1, attenuation: 1, pitch: 0.92 }]);
		const reload = sounds(run(user, idle, 60));
		expect(reload.map((e) => e.name)).toEqual(["weapons/izh43/open", "weapons/izh43/load", "weapons/izh43/load", "weapons/izh43/close"]);
		// CHAN_AUTO: handling noise never cuts off the shot still ringing out.
		expect(reload.every((e) => e.channel === 0)).toBe(true);
	});

	it("clicks when the trigger is pulled with nothing loaded and nothing to load", () =>
	{
		const user = armed("SS_IZH43");
		user.ammo.set("ss_shells", 0);
		run(user, firing, 3);
		run(user, idle, 80);
		expect(sounds(run(user, firing, 1)).map((e) => e.name)).toEqual(["weapons/dryfire"]);
	});

});

describe("running dry", () =>
{
	const ROSTER = ["SS_1911", "SS_AKM", "SS_IZH43", "SS_MP40", "SS_FAMAS", "SS_SKS", "SS_AWM"];
	const names = (events: WeaponEvent[]) => events.flatMap((e) => (e.type === "sound" ? [e.name] : e.type === "switched" ? [`switched:${e.weapon}`] : []));

	function emptied(name: string): WeaponUser
	{
		const user = armed(name);
		user.ammo.clear();
		user.ready!.clip = 0;
		run(user, idle, 40);
		user.events.length = 0;
		return user;
	}

	it("clicks every gun when it's empty and there's nothing to reload from", () =>
	{
		for (const name of ROSTER)
		{
			const user = emptied(name);
			expect(names(run(user, firing, 1)), name).toEqual(["weapons/dryfire"]);
			// And back to Ready afterwards (DryFire can come from SS_Weapon, which has no Ready of its own).
			run(user, idle, 20);
			expect(user.psprite.state?.index, name).toBe(user.ready!.info.labels.get("ready"));
		}
	});

	it("clicks once when you hold fire through the last round, then waits for a fresh press", () =>
	{
		const user = armed("SS_AKM");
		user.ammo.set("ss_riflerounds", 3);
		const held = names(run(user, firing, 40));
		expect(held.filter((n) => n === "weapons/dryfire")).toHaveLength(1);
		expect(held.filter((n) => n === "weapons/akm/fire")).toHaveLength(3);
		run(user, idle, 1);
		expect(names(run(user, firing, 1))).toEqual(["weapons/dryfire"]);
	});

	it("won't select a weapon with no ammo at all, unless selectEmpty is on", () =>
	{
		const user = armed("SS_1911", "SS_AWM", "SS_IZH43");
		user.ammo.set("ss_boltrounds", 0);
		user.weapons.get("ss_awm")!.clip = 0;
		expect(user.select("SS_AWM")).toBe(false);
		expect(user.pending).toBeNull();
		// A shell in reserve counts: selecting it would reload the empty barrels.
		user.ammo.set("ss_shells", 1);
		user.weapons.get("ss_izh43")!.clip = 0;
		expect(user.select("SS_IZH43")).toBe(true);
		user.selectEmpty = true;
		expect(user.select("SS_AWM")).toBe(true);
	});

	it("switches to the best weapon with ammo instead of clicking, with autoSwitch (Doom's rule)", () =>
	{
		const user = armed("SS_AKM", "SS_1911", "SS_IZH43", "SS_AWM");
		user.autoSwitch = true;
		user.ammo.set("ss_riflerounds", 0);
		user.ammo.set("ss_shells", 0);
		user.weapons.get("ss_izh43")!.clip = 0;
		// The IZH43 comes first by SelectionOrder, but it's empty; the 1911 beats the AWM.
		const events = names([...run(user, firing, 1), ...run(user, idle, 2 * RAISE_TICS + 4)]);
		expect(events).toEqual(["switched:SS_1911"]);
		expect(user.ready!.info.name).toBe("SS_1911");
	});

	it("still reloads instead of switching when there's reserve to reload from", () =>
	{
		const user = armed("SS_IZH43", "SS_1911");
		user.autoSwitch = true;
		user.ready!.clip = 0;
		run(user, firing, 1);
		run(user, idle, 60);
		expect(user.ready!.info.name).toBe("SS_IZH43");
		expect(user.ready!.clip).toBe(2);
	});
});
