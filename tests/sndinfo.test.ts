import { describe, expect, it } from "vitest";
import { parseSndInfo, resolveSound } from "../src/shared/defs/sndinfo";

const first = () => 0;

describe("sndinfo", () =>
{
	it("maps names to files, with GZDoom's $random, $alias and settings", () =>
	{
		const info = parseSndInfo(`
// comment
weapons/pistol		"weapons/pistol.mp3"	// trailing comment
Weapons/Shot1		weapons/shot1.mp3
weapons/shot2		/weapons/shot2.mp3
/* block
   comment */
$random weapons/shot { weapons/shot1
	weapons/shot2 }
$alias weapons/boom weapons/shot
$volume weapons/shot 0.5
$volume weapons/shot2 0.9
$pitchset weapons/shot 0.9 1.1
$pitchset weapons/pistol 1.2
$limit weapons/shot 3
$attenuation weapons/pistol 0.5
`, "s.txt");

		expect(info.warnings).toEqual([]);
		expect(resolveSound(info, "WEAPONS/PISTOL", first)).toEqual({ file: "weapons/pistol.mp3", volume: 1, pitch: 1.2, limit: 0, attenuation: 0.5 });
		// The name you play wins over the member it lands on; the member's own settings fill in the rest.
		const shot = resolveSound(info, "weapons/shot", (n) => n - 1)!;
		expect(shot).toMatchObject({ file: "weapons/shot2.mp3", volume: 0.5, limit: 3, attenuation: 1 });
		expect(shot.pitch).toBeCloseTo(1.1, 4);
		expect(resolveSound(info, "weapons/shot2", first)!.volume).toBe(0.9);
		expect(resolveSound(info, "weapons/boom", first)!.file).toBe("weapons/shot1.mp3");
		expect(resolveSound(info, "weapons/missing", first)).toBeNull();
	});

	it("rejects references to sounds that don't exist, with the line", () =>
	{
		expect(() => parseSndInfo("a a.mp3\n$random b { a c }", "s.txt")).toThrow("s.txt:2: b refers to 'c'");
		expect(() => parseSndInfo("$volume a 0.5", "s.txt")).toThrow("a has settings but no file");
		expect(() => parseSndInfo("a", "s.txt")).toThrow("expected a file name after 'a'");
		expect(() => parseSndInfo("$random a { b", "s.txt")).toThrow("missing its closing");
	});

	it("warns about GZDoom directives it doesn't do, and carries on", () =>
	{
		const info = parseSndInfo("$rolloff a 100 200\na a.mp3", "s.txt");
		expect(info.warnings).toEqual(["s.txt:1: $rolloff isn't supported; ignored"]);
		expect(info.sounds.has("a")).toBe(true);
	});
});
