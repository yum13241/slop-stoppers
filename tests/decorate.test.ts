import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { STOP, compileClasses, findState, loadDecorate } from "../src/shared/defs/compile";
import { parseDecorate } from "../src/shared/defs/decorate";
import { tokenize } from "../src/shared/defs/lexer";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

const compile = (source: string) =>
	compileClasses(parseDecorate(source, "test.txt").flatMap((item) => (item.type === "class" ? [item.def] : [])), {
		knownActions: KNOWN_WEAPON_ACTIONS,
		constants: WEAPON_CONSTANTS,
	});

describe("lexer", () =>
{
	it("keeps line numbers and treats #### and sprite names starting with digits as names", () =>
	{
		const tokens = tokenize('"####" "#" 0\n#### # 1 // comment\n2SHT A -1', "x");
		expect(tokens.map((t) => [t.kind, t.text, t.line])).toEqual([
			["string", "####", 1], ["string", "#", 1], ["number", "0", 1],
			["ident", "####", 2], ["ident", "#", 2], ["number", "1", 2],
			["ident", "2SHT", 3], ["ident", "A", 3], ["punct", "-", 3], ["number", "1", 3],
			["eof", "", 3],
		]);
	});

	it("reports unterminated strings with a line", () =>
	{
		expect(() => tokenize('Tag "oops\nnext', "w.txt")).toThrow(/w\.txt:1:5: unterminated string/);
	});
});

describe("states", () =>
{
	const source = `
Weapon Gun
{
	Weapon.AmmoType "Clip"
	+WEAPON.NOALERT
	States
	{
		Select:
			GUN A 1 A_Raise
			Wait

		Ready:
			GUN A 1 A_WeaponReady
			Loop

		Fire:
			GUNFire AB 2
			TNT1 C 0
			"####" "#" 3 { A_ReFire; A_GunFlash(); }
			Goto Ready+0

		Deselect:
			Goto Select

		Spawn:
			Stop
	}
}

Weapon BetterGun : Gun
{
	States
	{
		Fire:
			BETR A 1
			Goto Super::Fire
	}
}
`;

	it("expands frame letters and wires Loop, Wait and Goto", () =>
	{
		const { classes, warnings } = compile(source);
		expect(warnings).toEqual([]);
		const gun = classes.get("gun")!;
		const at = (label: string) => findState(gun, label)!;

		expect(gun.states[at("Select")]!.next).toBe(at("Select"));
		expect(gun.states[at("Ready")]!.next).toBe(at("Ready"));

		const fire = at("Fire");
		expect(gun.states.slice(fire, fire + 4).map((s) => `${s.sprite} ${s.frame}`)).toEqual(["GUNFire A", "GUNFire B", "TNT1 C", "#### #"]);
		expect(gun.states[fire + 3]!.actions.map((a) => a.name)).toEqual(["A_ReFire", "A_GunFlash"]);
		expect(gun.states[fire + 3]!.next).toBe(at("Ready"));

		expect(at("Deselect")).toBe(at("Select"));
		expect(at("Spawn")).toBe(STOP);
		expect(gun.properties.get("weapon.ammotype")).toEqual(["Clip"]);
		expect(gun.flags.get("noalert")).toBe(true);
	});

	it("takes an all-digit sprite name, which DECORATE's 4-character names never needed", () =>
	{
		const { classes, warnings } = compile("Weapon Pistol\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\t1911 A 1 A_WeaponReady\n\t\t\tLoop\n\t}\n}");
		expect(warnings).toEqual([]);
		const pistol = classes.get("pistol")!;
		expect(pistol.states[findState(pistol, "Ready")!]!.sprite).toBe("1911");
	});

	it("reads ZScript's invoker.GetClipAmount() as GetClipAmount()", () =>
	{
		const { classes, warnings } = compile('Weapon Gun\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tGUN A 1 A_JumpIf(invoker.GetClipAmount() == 0, "Ready")\n\t\t\tLoop\n\t}\n}');
		expect(warnings).toEqual([]);
		const gun = classes.get("gun")!;
		const call = gun.states[findState(gun, "Ready")!]!.actions[0]!;
		expect(call.args[0]).toMatchObject({ kind: "binary", left: { kind: "call", name: "GetClipAmount" } });
	});

	it("inherits labels and resolves Super:: against the parent", () =>
	{
		const { classes } = compile(source);
		const gun = classes.get("gun")!;
		const better = classes.get("bettergun")!;
		const fire = findState(better, "Fire")!;
		expect(better.states[fire]!.sprite).toBe("BETR");
		expect(better.states[fire]!.next).toBe(findState(gun, "Fire"));
		expect(findState(better, "Ready")).toBe(findState(gun, "Ready"));
	});

	it("only attaches an action on the same line as its frame", () =>
	{
		const items = parseDecorate("Actor A\n{\n\tStates\n\t{\n\t\tSpawn:\n\t\t\tAAAA A 1\n\t\t\tBBBB B 1 A_Light0\n\t\t\tStop\n\t}\n}", "t");
		const def = items[0]!.type === "class" ? items[0]!.def : null;
		expect(def!.states.filter((s) => s.type === "frames").map((s) => (s.type === "frames" ? s.actions.length : -1))).toEqual([0, 1]);
	});

	it("warns about actions we don't implement instead of failing", () =>
	{
		const { warnings } = compile("Weapon W\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_RailAttack(10)\n\t\t\tLoop\n\t}\n}");
		expect(warnings).toEqual(["test.txt:6: 'A_RailAttack' isn't implemented yet; it will do nothing"]);
	});

	it("gives file:line errors for bad Gotos and missing durations", () =>
	{
		expect(() => compile("Weapon W\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1\n\t\t\tGoto Nowhere\n\t}\n}")).toThrow(/test\.txt:7: Goto Nowhere: no state with that label/);
		expect(() => compile("Weapon W\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A\n\t\t\tLoop\n\t}\n}")).toThrow(/test\.txt:6:.*needs a duration/);
	});
});

describe("real files", () =>
{
	it("loads the game's own DECORATE with no warnings", async () =>
	{
		const root = join(__dirname, "../public/game");
		const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
		const { classes, warnings } = compileClasses(defs, { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS });
		expect(warnings).toEqual([]);
		for (const name of ["ss_1911", "ss_awm", "ss_izh43", "ss_akm", "ss_mp40", "ss_famas", "ss_sks"])
		{
			const weapon = classes.get(name)!;
			for (const label of ["Select", "Deselect", "Ready", "Fire"])
				expect(findState(weapon, label), `${name} ${label}`).toBeDefined();
		}
	});

	it("parses sniper.pk3's DECORATE (GZDoom code, tokens hacks and all)", () =>
	{
		const source = readFileSync(join(__dirname, "fixtures/sniper-pk3-decorate.txt"), "utf8") + "\nActor BulletPuff {}\n";
		const { classes, warnings } = compile(source);
		const rifle = classes.get("y_sniperrifle")!;
		expect(rifle.replaces).toBe("Chaingun");
		expect(rifle.properties.get("weapon.slotnumber")).toEqual([4]);
		// Goto Fire+1 from AltFire lands one state after Fire's first.
		const altFire = findState(rifle, "AltFire")!;
		expect(rifle.states[altFire + 1]!.next).toBe(findState(rifle, "Fire")! + 1);
		// Inventory-token actions are GZDoom-only; they load as warnings, not errors.
		expect(warnings.some((w) => w.includes("A_JumpIfInventory"))).toBe(true);
	});
});
