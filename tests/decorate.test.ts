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
Actor Gun : Weapon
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
			"####" "#" 3 { A_ReFire(); A_GunFlash(); }
			Goto Ready+0

		Deselect:
			Goto Select

		Spawn:
			Stop
	}
}

Actor BetterGun : Gun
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
		const { classes, warnings } = compile("Actor Pistol : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\t1911 A 1 A_WeaponReady\n\t\t\tLoop\n\t}\n}");
		expect(warnings).toEqual([]);
		const pistol = classes.get("pistol")!;
		expect(pistol.states[findState(pistol, "Ready")!]!.sprite).toBe("1911");
	});

	it("reads ZScript's invoker.GetClipAmount() as GetClipAmount()", () =>
	{
		const { classes, warnings } = compile('Actor Gun : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tGUN A 1 A_JumpIf(invoker.GetClipAmount() == 0, "Ready")\n\t\t\tLoop\n\t}\n}');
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
		const { warnings } = compile("Actor W : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_RailAttack(10)\n\t\t\tLoop\n\t}\n}");
		expect(warnings).toEqual(["test.txt:6: 'A_RailAttack' isn't implemented yet; it will do nothing"]);
	});

	it("gives file:line errors for bad Gotos and missing durations", () =>
	{
		expect(() => compile("Actor W : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1\n\t\t\tGoto Nowhere\n\t}\n}")).toThrow(/test\.txt:7: Goto Nowhere: no state with that label/);
		expect(() => compile("Actor W : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A\n\t\t\tLoop\n\t}\n}")).toThrow(/test\.txt:6:.*needs a duration/);
	});
});

describe("class headers", () =>
{
	it("takes ZScript's class and DECORATE's Actor, with each one's rules", () =>
	{
		const zscript = compile(`class W : Weapon\n{\n\tDefault\n\t{\n\t\tTag "Gun";\n\t\t+WEAPON.NOALERT\n\t}\n\taction void A_Mine() {}\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_WeaponReady();\n\t\t\tLoop;\n\t}\n}`);
		expect(zscript.classes.get("w")!.properties.get("tag")).toEqual(["Gun"]);
		const decorate = compile(`Actor W : Weapon\n{\n\tTag "Gun"\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_WeaponReady\n\t\t\tLoop\n\t}\n}`);
		expect(decorate.classes.get("w")!.properties.get("tag")).toEqual(["Gun"]);
		// DECORATE's Actor with no parent is an Actor.
		expect(compile("Actor Thing {}").classes.get("thing")!.parent!.name).toBe("Actor");
	});

	describe("punctuation", () =>
	{
		const actor = (body: string, top = "") => compile(`Actor W : Weapon\n{\n${top}\n\tStates\n\t{\n\t\tReady:\n${body}\n\t}\n}`);
		const inClass = (body: string, defaults = "\t\tTag \"Gun\";") =>
			compile(`class W : Weapon\n{\n\tDefault\n\t{\n${defaults}\n\t}\n\taction void A_Mine()\n\t{\n\t\tA_ReFire();\n\t}\n\tStates\n\t{\n\t\tReady:\n${body}\n\t}\n}`);

		it("in an Actor: bare calls, no semicolons outside { }, parentheses and semicolons inside, short flags", () =>
		{
			const ok = actor("\t\t\tW A 1 A_ReFire\n\t\t\tW A 1 A_ReFire(\"Ready\")\n\t\t\tW A 1 { A_ReFire(); A_WeaponReady(); }\n\t\t\tLoop", "\t+NOALERT\n\t+WEAPON.DONTBOB");
			expect(ok.warnings).toEqual([]);
			expect(ok.classes.get("w")!.flags.get("noalert")).toBe(true);
			expect(ok.classes.get("w")!.flags.get("dontbob")).toBe(true);
			expect(() => actor("\t\t\tW A 1 A_ReFire()\n\t\t\tLoop")).toThrow(/test\.txt:7:10: in an Actor, a call with no arguments is written without parentheses: 'A_ReFire'/);
			expect(() => actor("\t\t\tW A 1 { A_ReFire; }\n\t\t\tLoop")).toThrow(/inside \{ \}, calls have parentheses: 'A_ReFire\(\);'/);
			expect(() => actor("\t\t\tW A 1 { A_ReFire() }\n\t\t\tLoop")).toThrow(/inside \{ \}, each call ends with ';'/);
			// A ';' outside { } is UZDoom's "Unexpected ';'": after a frame, a flow word or a property.
			expect(() => actor("\t\t\tW A 1 A_ReFire;\n\t\t\tLoop")).toThrow(/test\.txt:7:18: an Actor \(DECORATE\) doesn't take ';' outside \{ \}/);
			expect(() => actor("\t\t\tW A 1 { A_ReFire(); };\n\t\t\tLoop")).toThrow(/doesn't take ';' outside/);
			expect(() => actor("\t\t\tW A 1\n\t\t\tLoop;")).toThrow(/test\.txt:8:.*doesn't take ';' outside/);
			expect(() => actor("\t\t\tW A 1\n\t\t\tLoop", "\tTag \"Gun\";")).toThrow(/test\.txt:3:.*doesn't take ';' outside/);
		});

		it("in a class: calls with parentheses, and semicolons where UZDoom's ZScript wants them", () =>
		{
			// Labels, flags, a frame's { } block and function declarations take no semicolon.
			const ok = inClass("\t\t\tW A 1 A_ReFire();\n\t\t\tW A 1;\n\t\t\tW A 1 { A_ReFire(); }\n\t\t\tGoto Ready;", "\t\tTag \"Gun\";\n\t\t+WEAPON.NOALERT\n\t\t+SOLID\n\t\t+NEVERRESPAWN");
			expect(ok.warnings).toEqual([]);
			expect(ok.classes.get("w")!.flags.get("noalert")).toBe(true);
			expect(() => inClass("\t\t\tW A 1 A_ReFire;\n\t\t\tLoop;")).toThrow(/test\.txt:14:10: in a class, calls have parentheses: 'A_ReFire\(\);'/);
			expect(() => inClass("\t\t\tW A 1 A_ReFire()\n\t\t\tLoop;")).toThrow(/test\.txt:14:.*in a class, frame lines end with ';'/);
			expect(() => inClass("\t\t\tW A 1\n\t\t\tLoop;")).toThrow(/in a class, frame lines end with ';'/);
			expect(() => inClass("\t\t\tW A 1;\n\t\t\tLoop")).toThrow(/test\.txt:15:.*in a class, 'Loop' ends with ';'/);
			expect(() => inClass("\t\t\tW A 1;\n\t\t\tGoto Ready")).toThrow(/in a class, 'Goto' ends with ';'/);
			expect(() => inClass("\t\t\tW A 1;\n\t\t\tLoop;", "\t\tTag \"Gun\"")).toThrow(/test\.txt:5:.*in a class, property lines end with ';'/);
			expect(() => inClass("\t\t\tW A 1;\n\t\t\tLoop;", "\t\t+NOALERT")).toThrow(/test\.txt:5:.*in a class, write this flag out in full: '\+WEAPON\.NOALERT'/);
			expect(() => inClass("\t\t\tW A 1;\n\t\t\tLoop;", "\t\t-ALWAYSPICKUP")).toThrow(/'-INVENTORY\.ALWAYSPICKUP'/);
		});
	});

	it("says what to write instead of the old kind headers", () =>
	{
		expect(() => compile("Weapon SS_Gun : SS_Weapon {}")).toThrow(/test\.txt:1:1: 'Weapon SS_Gun' isn't a class header; write 'class SS_Gun : SS_Weapon' \(or DECORATE's 'Actor SS_Gun : SS_Weapon'\)/);
		expect(() => compile("Ammo Shells {}")).toThrow(/write 'class Shells : Ammo'/);
	});

	it("keeps ZScript's additions out of DECORATE, and properties in a class's Default", () =>
	{
		expect(() => compile("class W {}")).toThrow(/'class W' with no parent would be an Object, not an actor; write 'class W : Actor'/);
		expect(() => compile(`class W : Weapon\n{\n\tTag "Gun"\n}`)).toThrow(/test\.txt:3:2: in a class, properties go in Default \{ \} \('Tag'\)/);
		expect(() => compile(`class W : Weapon\n{\n\t+WEAPON.NOALERT\n}`)).toThrow(/in a class, flags go in Default/);
		expect(() => compile(`Actor W : Weapon\n{\n\taction void A_Mine() {}\n}`)).toThrow(/test\.txt:3:2: action functions are ZScript's; make it 'class W : Weapon'/);
		expect(() => compile(`Actor W : Weapon\n{\n\tDefault\n\t{\n\t}\n}`)).toThrow(/Default \{ \} is ZScript's/);
		expect(() => compile(`Actor W : Weapon\n{\n\tStates(Weapon)\n\t{\n\t}\n}`)).toThrow(/States\(\.\.\.\) is ZScript's/);
		expect(() => compile(`Actor W : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_WeaponOffset(wy: 40)\n\t\t\tLoop\n\t}\n}`)).toThrow(/test\.txt:6: named arguments are ZScript's/);
	});
});

describe("action functions", () =>
{
	const source = `
class Base : Weapon
{
	action void A_Shoot(int damage, double spread = 2)
	{
		A_FireBullets(spread, 0, 1, damage);
		A_Kick();
	}

	virtual void A_Kick() { A_WeaponOffset(0, 40); }

	States
	{
		Fire:
			BASE A 1 A_Shoot(10);
			Goto Ready;

		Ready:
			BASE A 1 A_WeaponReady();
			Loop;
	}
}

class Child : Base
{
	override void A_Kick(void)
	{
		A_WeaponOffset(0, 50);
	}
}
`;

	it("compiles with parameters and defaults, and children inherit or replace them", () =>
	{
		const { classes, warnings } = compile(source);
		expect(warnings).toEqual([]);
		const base = classes.get("base")!;
		const shoot = base.functions.get("a_shoot")!;
		expect(shoot.params.map((p) => [p.type, p.name, p.fallback !== null])).toEqual([["int", "damage", false], ["double", "spread", true]]);
		expect(shoot.body.map((c) => c.name)).toEqual(["A_FireBullets", "A_Kick"]);
		const child = classes.get("child")!;
		expect(child.functions.get("a_shoot")!.owner).toBe("Base");
		expect(child.functions.get("a_kick")!.owner).toBe("Child");
		expect(base.functions.get("a_kick")!.owner).toBe("Base");
	});

	it("rejects calls and definitions that can't work", () =>
	{
		const weapon = (body: string, call = "A_Mine()") => `class W : Weapon\n{\n${body}\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 ${call};\n\t\t\tLoop;\n\t}\n}`;
		expect(() => compile(weapon("action void A_Mine(int a) {}"))).toThrow(/'A_Mine' needs a value for 'a'/);
		expect(() => compile(weapon("action void A_Mine() {}", "A_Mine(1)"))).toThrow(/'A_Mine' takes 0 arguments, not 1/);
		expect(() => compile(weapon("action void A_FireBullets() {}", "A_WeaponReady()"))).toThrow(/'A_FireBullets' is the name of a built-in action/);
		expect(() => compile(weapon("action void A_Mine() { A_Other(); }\naction void A_Other() { A_Mine(); }"))).toThrow(/calls itself \(A_Mine -> A_Other -> A_Mine\)/);
		expect(() => compile(weapon("action void A_Mine(int a = 1) { A_WeaponReady(WRF_NOFIER); }"))).toThrow(/test\.txt:3: A_WeaponReady: unknown name 'WRF_NOFIER'/);
		expect(() => compile(weapon("action int A_Mine() {}"))).toThrow(/functions can only be void/);
		expect(() => compile(weapon("", 'A_Jump("Ready", 256)'))).toThrow(/A_Jump takes the chance first, then the labels: A_Jump\(256, "Ready"\)/);
		expect(() => compile(weapon("action void A_Mine(int a = 1, int b) {}"))).toThrow(/'b' needs a default value/);
		expect(() => compile(weapon("action void A_Mine() {}\naction void A_Mine() {}"))).toThrow(/already has a function called 'A_Mine'/);
	});
});

describe("numbered jumps", () =>
{
	it("must land on one of the class's states", () =>
	{
		const weapon = (offset: number) => `Actor W : Weapon\n{\n\tStates\n\t{\n\t\tReady:\n\t\t\tW A 1 A_JumpIf(true, ${offset})\n\t\t\tW B 1\n\t\t\tLoop\n\t}\n}`;
		expect(compile(weapon(1)).warnings).toEqual([]);
		expect(() => compile(weapon(2))).toThrow(/test\.txt:6: A_JumpIf: jumping 2 states from here goes past the last state/);
		expect(() => compile(weapon(-1))).toThrow(/past the first state/);
	});
});

describe("named arguments", () =>
{
	const weapon = (call: string, extra = "") => `class W : Weapon
{
	action void A_Mine(int a, int b = 2, int c = 3, int d = 4) { A_WeaponOffset(a, b); }
${extra}
	States
	{
		Ready:
			W A 1 ${call};
			Loop;
	}
}`;
	const args = (call: string) =>
	{
		const gun = compile(weapon(call)).classes.get("w")!;
		return gun.states[findState(gun, "Ready")!]!.actions[0]!.args.map((arg) => (arg === null ? null : arg.kind === "number" ? arg.value : arg.kind));
	};

	it("puts them in place, ZScript's way, with UZDoom's parameter names", () =>
	{
		expect(args("A_WeaponPose(y: 48, pitch: 16)")).toEqual([null, 48, null, 16]);
		// Plain arguments carry on after a named one.
		expect(args("A_WeaponPose(-2, 36, pitch: 2, 0, 8)")).toEqual([-2, 36, null, 2, 0, 8]);
		expect(args("A_WeaponOffset(wy: 40)")).toEqual([null, 40]);
		expect(args("A_FireBullets(3, 1.5, 1, 16, flags: 0)")).toEqual([3, 1.5, 1, 16, null, 0]);
		expect(args("A_Mine(1, c: 5)")).toEqual([1, null, 5]);
		expect(args("A_Mine(1, C: 5)")).toEqual([1, null, 5]);
		expect(args("A_AlertMonsters(flags: AMF_TARGETEMITTER)")).toEqual([null, "name"]);
	});

	it("rejects what UZDoom rejects", () =>
	{
		expect(() => compile(weapon("A_WeaponPose(pitch: 1, y: 2)"))).toThrow(/test\.txt:8: 'y' comes before an argument already passed/);
		expect(() => compile(weapon("A_WeaponPose(tilt: 1)"))).toThrow(/'A_WeaponPose' has no parameter called 'tilt'/);
		expect(() => compile(weapon("A_FireBullets(spread_xy: 1, spread_z: 1, numbullets: 1, damageperbullet: 5)"))).toThrow(/named arguments can only come after the required ones \(spread_xy, spread_z, numbullets, damageperbullet\)/);
		expect(() => compile(weapon("A_Mine(b: 1)"))).toThrow(/after the required ones \(a\)/);
		expect(() => compile(weapon("A_Mine(1, d: 1, 2)"))).toThrow(/too many arguments for 'A_Mine'/);
		expect(() => compile(weapon('A_JumpIf(expression: true, label: "Ready")'))).toThrow(/after the required ones \(expression, label\)/);
		expect(() => compile(weapon("A_WeaponReady(random(min: 1, 2))"))).toThrow(/named arguments only work in action calls/);
	});
});

describe("0-tic loops", () =>
{
	const weapon = (action: string) => `Actor W : Weapon
{
	States
	{
		Ready:
			W A 1 A_WeaponReady
			Loop
		Spin:
			W A 0 A_StartSound("x")
			W A 0 ${action}
			Loop
	}
}`;

	it("rejects ones nothing can jump out of, and takes ones that jump", () =>
	{
		// A_GunFlash doesn't jump, and an action we don't implement does nothing.
		expect(() => compile(weapon("A_GunFlash"))).toThrow(/test\.txt:9: 'W': these 0-tic states loop forever/);
		expect(() => compile(weapon("A_SomethingFromUZDoom"))).toThrow(/loop forever/);
		expect(compile(weapon('ResolveState("Ready")')).warnings).toEqual([]);
		expect(compile(weapon('A_JumpIf(GetClipAmount() == 0, "Ready")')).warnings).toEqual([]);
	});
});

describe("reload sequences", () =>
{
	const weapon = (end: string) => `
class Gun : Weapon
{
	Default
	{
		Weapon.AmmoType "Shell";
		Weapon.ClipCapacity 2;
	}
	action void A_LoadShell() { A_ReloadOneRound(); }
	States
	{
		Ready:
			GUN A 1 A_WeaponReady();
			Loop;
		Fire:
			GUN A 5 A_FireBullets(1, 1, 1, 5);
			Goto Ready;
		Reload:
			GUN A 0 A_CheckReloadDone();
			GUN A 5 A_LoadShell();
			GUN A 5 A_JumpIf(GetClipAmount() == 2, "Shut");
			GUN A 5 A_LoadShell();
		Shut:
			GUN A 5 A_ReFire();
${end}
	}
}`;

	it("needs A_CheckReloadDone between A_ReloadOneRound and Ready", () =>
	{
		expect(() => compile(weapon("\t\t\tGoto Ready;"))).toThrow(/test\.txt:20: 'Gun': this A_ReloadOneRound can reach Ready without passing A_CheckReloadDone/);
		// Ending in it is fine; so is A_ReFire's way into Fire, since firing ends a reload.
		expect(compile(weapon("\t\t\tGUN A 0 A_CheckReloadDone();\n\t\t\tGoto Ready;")).warnings).toEqual([]);
	});
});

describe("real files", () =>
{
	it("loads a whole game's DECORATE with no warnings", async () =>
	{
		const root = join(__dirname, "fixtures/game");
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

	it("parses sniper.pk3's DECORATE (UZDoom code, tokens hacks and all)", () =>
	{
		const source = readFileSync(join(__dirname, "fixtures/sniper-pk3-decorate.txt"), "utf8") + "\nActor BulletPuff {}\n";
		const { classes, warnings } = compile(source);
		const rifle = classes.get("y_sniperrifle")!;
		expect(rifle.replaces).toBe("Chaingun");
		expect(rifle.properties.get("weapon.slotnumber")).toEqual([4]);
		// Goto Fire+1 from AltFire lands one state after Fire's first.
		const altFire = findState(rifle, "AltFire")!;
		expect(rifle.states[altFire + 1]!.next).toBe(findState(rifle, "Fire")! + 1);
		// Inventory-token actions are UZDoom-only; they load as warnings, not errors.
		expect(warnings.some((w) => w.includes("A_JumpIfInventory"))).toBe(true);
	});
});
