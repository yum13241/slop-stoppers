import { describe, expect, it } from "vitest";
import { Bob, quakeBob } from "../src/client/bob";
import { compileClasses } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

const compile = (source: string) => compileClasses(parseDecorate(source, "test.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
	knownActions: KNOWN_WEAPON_ACTIONS,
	constants: WEAPON_CONSTANTS,
}).classes;

const classes = compile(`
Actor Plain : Weapon
{
}
Actor Wide : Weapon
{
	Weapon.BobRangeX 2
	Weapon.BobRangeY 3
}
Actor Steady : Weapon
{
	+WEAPON.DONTBOB
}
Actor Smooth : Weapon
{
	Weapon.BobStyle "Smooth"
}
Actor Walker : PlayerPawn
{
	Player.ViewBob 1
}
Actor QuakeGun : Weapon
{
	Weapon.BobStyle Quake
}
Actor QuakeWalker : PlayerPawn
{
	Player.ViewBob 1
	Player.ViewBobStyle Quake
}
Actor Still : PlayerPawn
{
}
`);
const get = (name: string) => classes.get(name.toLowerCase())!;

/** A bob after a second of running at top speed. */
function walked(weapon: string, player = "Still", ready = true): Bob
{
	const bob = new Bob();
	for (let i = 0; i < 35; i++)
		bob.tic(10, true, 10, ready, get(weapon), get(player));
	return bob;
}

describe("bob", () =>
{
	it("reads Weapon.BobStyle as a bare word or quoted, and refuses unknown styles", () =>
	{
		expect(get("Smooth").properties.get("weapon.bobstyle")).toEqual(["smooth"]);
		expect(compile("Actor Gun : Weapon\n{\n\tWeapon.BobStyle InverseAlpha\n}").get("gun")!.properties.get("weapon.bobstyle")).toEqual(["inversealpha"]);
		expect(() => compile("Actor Gun : Weapon\n{\n\tWeapon.BobStyle Wobbly\n}")).toThrow(/Weapon.BobStyle/);
		expect(get("QuakeWalker").properties.get("player.viewbobstyle")).toEqual(["quake"]);
		expect(() => compile("Actor Guy : PlayerPawn\n{\n\tPlayer.ViewBobStyle Normal\n}")).toThrow(/Player.ViewBobStyle/);
	});

	it("scales the swing by Weapon.BobRangeX and BobRangeY", () =>
	{
		const plain = walked("Plain").weapon(1, get("Plain"));
		const wide = walked("Wide").weapon(1, get("Wide"));
		expect(plain.y).not.toBe(0);
		expect(wide.x).toBeCloseTo(plain.x * 2);
		expect(wide.y).toBeCloseTo(plain.y * 3);
	});

	it("holds the gun still with +WEAPON.DONTBOB, or while its frame doesn't allow bob", () =>
	{
		expect(walked("Steady").weapon(1, get("Steady"))).toEqual({ x: 0, y: 0, z: 0 });
		expect(walked("Plain", "Still", false).weapon(1, get("Plain"))).toEqual({ x: 0, y: 0, z: 0 });
	});

	it("leaves the camera alone unless the player class sets Player.ViewBob", () =>
	{
		expect(walked("Plain", "Still").view(1, get("Still"))).toBe(0);
		expect(walked("Plain", "Walker").view(1, get("Walker"))).not.toBe(0);
		// Only the camera: ViewBob doesn't change the gun's swing, unlike UZDoom.
		expect(walked("Plain", "Walker").weapon(1, get("Plain"))).toEqual(walked("Plain", "Still").weapon(1, get("Plain")));
	});

	it("swings at the same rate however fast you go, only bigger", () =>
	{
		const positions = (speed: number) =>
		{
			const bob = new Bob();
			const seen: number[] = [];
			for (let i = 0; i < 70; i++)
			{
				bob.tic(speed, true, 10, true, get("Plain"), get("Still"));
				seen.push(bob.weapon(1, get("Plain")).x);
			}
			return seen;
		};
		// Past the class's top speed (strafe running), the size stops growing and the timing is the same.
		expect(positions(20)).toEqual(positions(10));
		const half = positions(5);
		const full = positions(10);
		expect(half.map(Math.sign)).toEqual(full.map(Math.sign));
	});

	it("follows Quake's V_CalcBob: speed x 0.02, 30% steady and 70% sine, between 4 up and 7 down", () =>
	{
		expect(quakeBob(1, 0)).toBe(0);
		// 100 units per second: 2 units, so 0.6 up to 2 and back down to -0.8.
		expect(quakeBob(Math.PI / 2, 100)).toBeCloseTo(2);
		expect(quakeBob(-Math.PI / 2, 100)).toBeCloseTo(-0.8);
		// Running speed cuts the top flat at 4.
		expect(quakeBob(Math.PI / 2, 320)).toBe(4);
		expect(quakeBob(-Math.PI / 2, 2000)).toBe(-7);
	});

	it("moves the Quake gun only forward and back, in step with the Quake camera, in the air too", () =>
	{
		const bob = new Bob();
		let pushed = 0;
		for (let i = 0; i < 40; i++)
		{
			bob.tic(5, i < 20, 10, true, get("QuakeGun"), get("QuakeWalker"));
			const gun = bob.weapon(1, get("QuakeGun"));
			const view = bob.view(1, get("QuakeWalker"));
			expect([gun.x, gun.y]).toEqual([0, 0]);
			// Quake pushes the gun forward by 0.4 x the bob that raises the camera.
			expect(gun.z).toBeCloseTo(view * 0.4 * (1 - 0.8 ** (i + 1)), 6);
			pushed = Math.max(pushed, Math.abs(gun.z));
		}
		expect(pushed).toBeGreaterThan(0);
	});

	it("doesn't move while standing still", () =>
	{
		const bob = new Bob();
		for (let i = 0; i < 35; i++)
			bob.tic(0, true, 10, true, get("Plain"), get("Walker"));
		expect(bob.weapon(1, get("Plain"))).toEqual({ x: 0, y: 0, z: 0 });
		expect(bob.view(1, get("Walker"))).toBe(0);
	});
});
