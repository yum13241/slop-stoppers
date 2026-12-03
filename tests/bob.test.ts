import { describe, expect, it } from "vitest";
import { Bob } from "../src/client/bob";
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
		bob.tic(10, 10, ready, get(weapon), get(player));
	return bob;
}

describe("bob", () =>
{
	it("reads Weapon.BobStyle as a bare word or quoted, and refuses unknown styles", () =>
	{
		expect(get("Smooth").properties.get("weapon.bobstyle")).toEqual(["smooth"]);
		expect(compile("Actor Gun : Weapon\n{\n\tWeapon.BobStyle InverseAlpha\n}").get("gun")!.properties.get("weapon.bobstyle")).toEqual(["inversealpha"]);
		expect(() => compile("Actor Gun : Weapon\n{\n\tWeapon.BobStyle Wobbly\n}")).toThrow(/Weapon.BobStyle/);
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
		expect(walked("Steady").weapon(1, get("Steady"))).toEqual({ x: 0, y: 0 });
		expect(walked("Plain", "Still", false).weapon(1, get("Plain"))).toEqual({ x: 0, y: 0 });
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
				bob.tic(speed, 10, true, get("Plain"), get("Still"));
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

	it("doesn't move while standing still", () =>
	{
		const bob = new Bob();
		for (let i = 0; i < 35; i++)
			bob.tic(0, 10, true, get("Plain"), get("Walker"));
		expect(bob.weapon(1, get("Plain"))).toEqual({ x: 0, y: 0 });
		expect(bob.view(1, get("Walker"))).toBe(0);
	});
});
