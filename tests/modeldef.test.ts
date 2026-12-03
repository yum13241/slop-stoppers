import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findBinding, parseModelDef } from "../src/shared/defs/modeldef";

describe("modeldef", () =>
{
	it("maps sprite frames to clips and reads the palette", () =>
	{
		const file = parseModelDef(`
Material "Wood" Color "B5703A"

Model AWM
{
	Path "models/weapons/"
	Model 0 "awm.glb"
	Scale 0.5 0.5 0.5
	Offset 0.1 -0.1 -0.4
	CenterOffset 0 -0.2 -0.35
	Material "Wood" Color "112233"

	Frame AWM A 0 ""
	Frame AWMBolt BCD 0 "FireWOBullet" 5 Speed 1.1
	Frame AWMScope A -1
	FrameIndex AWMFire A 0 "FireWOBullet" 6
	FrameIndex AWMFire B 0 3
	FrameIndex AWMFire C 0 "FireWOBullet" 9 Blend
}
`, "m.txt");

		expect(file.materials.get("Wood")).toBe(0xb5703a);
		const [awm] = file.models;
		expect(awm!.path).toBe("models/weapons");
		expect(awm!.materials.get("Wood")).toBe(0x112233);
		expect(awm!.offset).toEqual([0.1, -0.1, -0.4]);
		expect(awm!.centerOffset).toEqual([0, -0.2, -0.35]);

		const bolt = findBinding(file.models, "awm", "awmbolt", "c");
		expect(bolt?.binding).toMatchObject({ modelIndex: 0, clip: "FireWOBullet", startTic: 5, speed: 1.1 });
		expect(findBinding(file.models, "AWM", "AWMScope", "A")?.binding.modelIndex).toBe(-1);
		expect(findBinding(file.models, "AWM", "AWM", "B")).toBeNull();
		expect(bolt?.binding.pose).toBeNull();
		// A FrameIndex with a clip holds one keyframe; GZDoom's form without one is the rest pose.
		expect(findBinding(file.models, "AWM", "AWMFire", "A")?.binding).toMatchObject({ clip: "FireWOBullet", pose: 6 });
		expect(findBinding(file.models, "AWM", "AWMFire", "B")?.binding).toMatchObject({ clip: "", pose: null });
		expect(findBinding(file.models, "AWM", "AWMFire", "A")?.binding.blend).toBe(false);
		expect(findBinding(file.models, "AWM", "AWMFire", "C")?.binding).toMatchObject({ pose: 9, blend: true });
	});

	it("rejects a Frame that names a model index with no Model line", () =>
	{
		expect(() => parseModelDef('Model X\n{\n\tFrame X A 1 ""\n}', "m.txt")).toThrow(/m\.txt:3:.*model index 1/);
	});

	it("reads Muzzle lines (one per barrel) and MuzzleFlash", () =>
	{
		const file = parseModelDef('Model X\n{\n\tMuzzle -0.01 0.05 -0.27\n\tMuzzle 0.01, 0.05, -0.27\n\tMuzzleFlash "sprites/flash.png" 0.035\n}', "m.txt");
		const [x] = file.models;
		expect(x!.muzzles).toEqual([[-0.01, 0.05, -0.27], [0.01, 0.05, -0.27]]);
		expect(x!.muzzleFlash).toEqual({ file: "sprites/flash.png", size: 0.035 });
	});

	it("takes an all-digit sprite name", () =>
	{
		const file = parseModelDef('Model X\n{\n\tModel 0 "x.glb"\n\tFrame 1911 A 0 ""\n}', "m.txt");
		expect(findBinding(file.models, "X", "1911", "A")?.binding.modelIndex).toBe(0);
	});

	it("loads the game's modeldef.txt", () =>
	{
		const file = parseModelDef(readFileSync(join(__dirname, "../public/game/modeldef.txt"), "utf8"), "modeldef.txt");
		expect(file.models.map((m) => m.className)).toEqual(["SS_1911", "SS_AWM", "SS_IZH43", "SS_AKM", "SS_MP40", "SS_FAMAS", "SS_SKS", "SS_AmmoBox", "SS_HealthSmall", "SS_HealthLarge", "SS_Overheal", "SS_ArmorLight", "SS_ArmorHeavy"]);
	});
});
