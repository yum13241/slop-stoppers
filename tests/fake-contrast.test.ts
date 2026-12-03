import { describe, expect, it } from "vitest";
import { fakeContrast } from "../src/client/fake-contrast";

const shade = { horiz: -8, vert: 8 };

describe("fake contrast", () =>
{
	it("lightens walls running north-south on the map and darkens walls running east-west", () =>
	{
		// Facing east (map +x, our +x): the wall runs north-south.
		expect(fakeContrast({ x: 1, y: 0, z: 0 }, shade)).toBeCloseTo(1 + 8 / 128);
		// Facing north (map +y, our -z): the wall runs east-west.
		expect(fakeContrast({ x: 0, y: 0, z: -1 }, shade)).toBeCloseTo(1 - 8 / 128);
		// Facing the other way changes nothing: it's the same wall.
		expect(fakeContrast({ x: -1, y: 0, z: 0 }, shade)).toBe(fakeContrast({ x: 1, y: 0, z: 0 }, shade));
	});

	it("blends walls at an angle, leaves floors alone, and fades in with a slope's lean", () =>
	{
		const diagonal = Math.SQRT1_2;
		expect(fakeContrast({ x: diagonal, y: 0, z: diagonal }, shade)).toBe(1);
		expect(fakeContrast({ x: 0, y: 1, z: 0 }, shade)).toBe(1);
		expect(fakeContrast({ x: 0, y: -1, z: 0 }, shade)).toBe(1);
		const ramp = fakeContrast({ x: 0.5, y: Math.sqrt(0.75), z: 0 }, shade);
		expect(ramp).toBeGreaterThan(1);
		expect(ramp).toBeLessThan(fakeContrast({ x: 1, y: 0, z: 0 }, shade));
	});

	it("does nothing with evenlighting", () =>
	{
		expect(fakeContrast({ x: 1, y: 0, z: 0 }, { horiz: 0, vert: 0 })).toBe(1);
		expect(fakeContrast({ x: 0, y: 0, z: 1 }, { horiz: 0, vert: 0 })).toBe(1);
	});
});
