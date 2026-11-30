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

Model K89
{
	Path "models/weapons/"
	Model 0 "k89.glb"
	Scale 0.5 0.5 0.5
	Offset 0.1 -0.1 -0.4
	CenterOffset 0 -0.2 -0.35
	Material "Wood" Color "112233"

	Frame K89 A 0 ""
	Frame K89Bolt BCD 0 "FireWOBullet" 5 Speed 1.1
	Frame K89Scope A -1
}
`, "m.txt");

		expect(file.materials.get("Wood")).toBe(0xb5703a);
		const [k89] = file.models;
		expect(k89!.path).toBe("models/weapons");
		expect(k89!.materials.get("Wood")).toBe(0x112233);
		expect(k89!.offset).toEqual([0.1, -0.1, -0.4]);
		expect(k89!.centerOffset).toEqual([0, -0.2, -0.35]);

		const bolt = findBinding(file.models, "k89", "k89bolt", "c");
		expect(bolt?.binding).toMatchObject({ modelIndex: 0, clip: "FireWOBullet", startTic: 5, speed: 1.1 });
		expect(findBinding(file.models, "K89", "K89Scope", "A")?.binding.modelIndex).toBe(-1);
		expect(findBinding(file.models, "K89", "K89", "B")).toBeNull();
	});

	it("rejects a Frame that names a model index with no Model line", () =>
	{
		expect(() => parseModelDef('Model X\n{\n\tFrame X A 1 ""\n}', "m.txt")).toThrow(/m\.txt:3:.*model index 1/);
	});

	it("loads the game's modeldef.txt", () =>
	{
		const file = parseModelDef(readFileSync(join(__dirname, "../public/game/modeldef.txt"), "utf8"), "modeldef.txt");
		expect(file.models.map((m) => m.className)).toEqual(["SS_1911", "SS_AWM", "SS_DoubleShotgun", "SS_AK47", "SS_MP40", "SS_FAMAS", "SS_SKS"]);
	});
});
