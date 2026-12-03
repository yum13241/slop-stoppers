// Turns parsed classes into flat state tables the sim can step through, the same way UZDoom
// does: every frame letter becomes its own state, and Loop/Wait/Goto become "next" indices.
import { ActionCall, ClassDef, DecorateItem, FunctionDef, StateItem, parseDecorate } from "./decorate";
import { DefsError } from "./lexer";
import { Expr, Value, evaluate, isConstant } from "./expr";

/** "next" value for Stop/Fail: the state ends and the object (or weapon sprite) goes away. */
export const STOP = -1;

export interface CompiledState
{
	index: number;
	sprite: string;
	frame: string;
	/** Fixed duration, or an expression like random(2, 4) the sim rolls each time. */
	tics: number | Expr;
	bright: boolean;
	offset: [number, number] | null;
	actions: ActionCall[];
	next: number;
	owner: string;
	file: string;
	line: number;
}

export interface FunctionInfo extends FunctionDef
{
	/** The class that defined it. */
	owner: string;
	file: string;
}

/** One Player.StartItem line: what a player of this class spawns with. */
export interface StartItem
{
	name: string;
	/** For ammo, how much; a weapon is just given (with a full clip, but no ammo of its own). */
	amount: number;
	file: string;
	line: number;
}

/** Weapon.BobStyle's values: UZDoom's shapes for the weapon's bob, and our Quake (see the client's bob.ts). */
export const BOB_STYLE_NAMES = ["Normal", "Inverse", "Alpha", "InverseAlpha", "Smooth", "InverseSmooth", "Quake"] as const;
export type BobStyle = Lowercase<typeof BOB_STYLE_NAMES[number]>;
/** Player.ViewBobStyle's values (ours): UZDoom's camera bob, or Quake's. */
export const VIEW_BOB_STYLE_NAMES = ["Doom", "Quake"] as const;
export type ViewBobStyle = Lowercase<typeof VIEW_BOB_STYLE_NAMES[number]>;
/** Properties whose value is one word from a list, written bare as UZDoom does or quoted. */
const WORD_PROPERTIES: ReadonlyMap<string, { name: string; words: readonly string[] }> = new Map([
	["weapon.bobstyle", { name: "Weapon.BobStyle", words: BOB_STYLE_NAMES }],
	["player.viewbobstyle", { name: "Player.ViewBobStyle", words: VIEW_BOB_STYLE_NAMES }],
]);

/** UZDoom's weapon slots: keys 1 to 9, and 0. */
export const WEAPON_SLOT_COUNT = 10;

export interface ClassInfo
{
	name: string;
	/** The built-in root this class descends from: Actor, Weapon, Ammo, Armor, Health, Powerup, Inventory or PlayerPawn. */
	root: string;
	parent: ClassInfo | null;
	replaces: string | null;
	properties: Map<string, Value[]>;
	flags: Map<string, boolean>;
	states: CompiledState[];
	/** Lowercase label -> state index, or STOP for labels that lead straight to Stop. */
	labels: Map<string, number>;
	/**
	 * Lowercase name -> action function, the parent's included. A class's own replaces its parent's,
	 * also in the states it inherits (like a ZScript virtual function).
	 */
	functions: Map<string, FunctionInfo>;
	/**
	 * Player.StartItem lines, in the order written. Like UZDoom, a class with any of its own
	 * replaces its parent's whole list; one with none keeps the parent's.
	 */
	startItems: StartItem[];
	/**
	 * Player.WeaponSlot, one entry per slot (0 to 9): the weapons in it, in order, or null where
	 * this class and its parents set nothing. Each slot a class sets replaces just that slot.
	 */
	weaponSlots: ({ weapons: string[]; file: string; line: number } | null)[];
	file: string;
	line: number;
}

export interface CompileResult
{
	classes: Map<string, ClassInfo>;
	warnings: string[];
}

/**
 * An action's parameters, for named arguments: UZDoom's own parameter names for its actions.
 * The first `required` have no default. `varargs`: more arguments can follow (A_Jump's labels).
 */
export interface ActionSignature
{
	params: readonly string[];
	required: number;
	varargs?: boolean;
}

export interface CompileOptions
{
	/** Action names the sim implements (any case). Unknown ones are warnings, so pasted UZDoom code still loads. */
	knownActions?: ReadonlyMap<string, ActionSignature | null>;
	/** Named constants usable in Offset() and property values. */
	constants?: ReadonlyMap<string, Value>;
}

// These exist before any game file loads; LightDone is there because so much UZDoom code jumps to it.
const BUILTIN_SOURCE = `
Actor Actor {}
Actor Inventory : Actor {}
Actor Weapon : Inventory
{
	States
	{
		LightDone:
			TNT1 A 0 A_Light0
			Stop
	}
}
Actor Ammo : Inventory {}
Actor Armor : Inventory {}
Actor BasicArmorPickup : Armor {}
Actor BasicArmorBonus : Armor {}
Actor BackpackItem : Inventory {}
Actor Health : Inventory {}
Actor Powerup : Inventory {}
Actor PlayerPawn : Actor {}
`;

const ROOTS = new Set(["actor", "inventory", "weapon", "ammo", "armor", "health", "powerup", "playerpawn"]);

/** Reads a file by its path relative to the game folder; used for #include. */
export type FileReader = (path: string) => Promise<string>;

/** Parses a root file and everything it #includes, in include order. */
export async function loadDecorate(rootPath: string, read: FileReader): Promise<ClassDef[]>
{
	const defs: ClassDef[] = [];
	const visiting = new Set<string>();

	const visit = async (path: string, from: { file: string; line: number } | null) =>
	{
		if (visiting.has(path))
			throw new DefsError(`'${path}' includes itself`, from?.file ?? path, from?.line ?? 0);
		visiting.add(path);

		let source: string;
		try
		{
			source = await read(path);
		}
		catch (error)
		{
			if (from)
				throw new DefsError(`can't read included file '${path}'`, from.file, from.line);
			throw error;
		}

		for (const item of parseDecorate(source, path) as DecorateItem[])
		{
			if (item.type === "include")
				await visit(resolvePath(path, item.path), item);
			else
				defs.push(item.def);
		}
		visiting.delete(path);
	};

	await visit(rootPath, null);
	return defs;
}

function resolvePath(from: string, include: string): string
{
	if (include.startsWith("/"))
		return include.slice(1);
	const base = from.includes("/") ? from.slice(0, from.lastIndexOf("/") + 1) : "";
	const parts: string[] = [];
	for (const part of (base + include).split("/"))
	{
		if (part === "..")
			parts.pop();
		else if (part !== "." && part !== "")
			parts.push(part);
	}
	return parts.join("/");
}

export function compileClasses(defs: ClassDef[], options: CompileOptions = {}): CompileResult
{
	const warnings: string[] = [];
	const classes = new Map<string, ClassInfo>();
	const builtins = parseDecorate(BUILTIN_SOURCE, "<builtin>").map((item) => (item as { def: ClassDef }).def);
	const pending = new Map<string, ClassDef>();

	for (const def of [...builtins, ...defs])
	{
		const key = def.name.toLowerCase();
		const existing = pending.get(key);
		if (existing && existing.file !== "<builtin>")
			throw new DefsError(`'${def.name}' is already defined at ${existing.file}:${existing.line}`, def.file, def.line);
		pending.set(key, def);
	}

	const building = new Set<string>();
	const build = (def: ClassDef): ClassInfo =>
	{
		const key = def.name.toLowerCase();
		const done = classes.get(key);
		if (done)
			return done;
		if (building.has(key))
			throw new DefsError(`'${def.name}' inherits from itself`, def.file, def.line);
		building.add(key);

		let parent: ClassInfo | null = null;
		const parentName = def.parent ?? (key === "actor" ? null : "Actor");
		if (parentName)
		{
			const parentDef = pending.get(parentName.toLowerCase());
			if (!parentDef)
				throw new DefsError(`'${def.name}' inherits from '${parentName}', which isn't defined`, def.file, def.line);
			parent = build(parentDef);
		}

		const info = compileClass(def, parent, options, warnings);
		classes.set(key, info);
		building.delete(key);
		return info;
	};

	for (const def of pending.values())
		build(def);

	for (const info of classes.values())
		checkInventoryLists(info, classes, warnings);
	return { classes, warnings };
}

/**
 * Start items and weapon slots name other classes, which may be defined in files included later,
 * so they're checked once everything is built. A misspelled name is an error: otherwise everyone
 * would quietly spawn without that gun.
 */
function checkInventoryLists(info: ClassInfo, classes: ReadonlyMap<string, ClassInfo>, warnings: string[]): void
{
	// Inherited entries were checked with the parent.
	for (const item of info.startItems)
	{
		if (info.parent?.startItems.includes(item))
			continue;
		const target = classes.get(item.name.toLowerCase());
		if (!target)
			throw new DefsError(`Player.StartItem: there's no class called '${item.name}'`, item.file, item.line);
		if (!isDescendant(target, "Inventory"))
			throw new DefsError(`Player.StartItem: '${target.name}' isn't an inventory item, so it can't be given to a player`, item.file, item.line);
		if (target.root !== "weapon" && target.root !== "ammo")
			warnings.push(`${item.file}:${item.line}: Player.StartItem '${target.name}': only weapons and ammo can be start items for now; it won't be given`);
	}
	for (const slot of info.weaponSlots)
	{
		if (!slot || info.parent?.weaponSlots.includes(slot))
			continue;
		for (const name of slot.weapons)
		{
			const target = classes.get(name.toLowerCase());
			if (!target)
				throw new DefsError(`Player.WeaponSlot: there's no class called '${name}'`, slot.file, slot.line);
			if (!isDescendant(target, "Weapon"))
				throw new DefsError(`Player.WeaponSlot: '${target.name}' isn't a weapon`, slot.file, slot.line);
		}
	}
}

function compileClass(def: ClassDef, parent: ClassInfo | null, options: CompileOptions, warnings: string[]): ClassInfo
{
	const key = def.name.toLowerCase();
	const constants = options.constants ?? new Map<string, Value>();
	const constantContext = {
		constant: (name: string) => constants.get(name.toUpperCase()) ?? constants.get(name),
		call: () => undefined,
	};
	// Property values may be bare words (Weapon.Slot Primary), which read as their own name.
	const propertyContext = {
		constant: (name: string) => constants.get(name.toUpperCase()) ?? name,
		call: () => undefined,
	};

	const info: ClassInfo = {
		name: def.name,
		root: ROOTS.has(key) ? key : parent?.root ?? "actor",
		parent,
		replaces: def.replaces,
		properties: new Map(parent?.properties),
		flags: new Map(parent?.flags),
		states: parent ? [...parent.states] : [],
		labels: new Map(parent?.labels),
		functions: new Map(parent?.functions),
		startItems: parent ? [...parent.startItems] : [],
		weaponSlots: parent ? [...parent.weaponSlots] : Array.from({ length: WEAPON_SLOT_COUNT }, () => null),
		file: def.file,
		line: def.line,
	};

	let ownStartItems = false;
	for (const property of def.properties)
	{
		// UZDoom writes these as a bare word (Weapon.BobStyle InverseSmooth); quotes work too.
		const wordProperty = WORD_PROPERTIES.get(property.name.toLowerCase());
		if (wordProperty)
		{
			const [only] = property.values;
			const word = (only?.kind === "name" ? only.name : only?.kind === "string" ? only.value : "").toLowerCase();
			if (property.values.length !== 1 || !wordProperty.words.some((allowed) => allowed.toLowerCase() === word))
				throw new DefsError(`${wordProperty.name}: expected one of ${wordProperty.words.join(", ")}`, def.file, property.line);
			info.properties.set(property.name.toLowerCase(), [word]);
			continue;
		}
		let values: Value[];
		try
		{
			values = property.values.map((v) => evaluate(v, propertyContext));
		}
		catch (error)
		{
			throw new DefsError(`property ${property.name}: ${(error as Error).message}`, def.file, property.line);
		}
		const fail = (message: string): never =>
		{
			throw new DefsError(`${property.name}: ${message}`, def.file, property.line);
		};
		switch (property.name.toLowerCase())
		{
			// These two can be given many times, so they're kept as lists instead of properties.
			case "player.startitem":
			{
				if (!ownStartItems)
					info.startItems = [];
				ownStartItems = true;
				if (values.length < 1 || values.length > 2)
					fail("expected a class name and an optional amount: Player.StartItem \"SS_Shells\", 40");
				const amount = values.length > 1 ? Number(values[1]) : 1;
				if (!Number.isInteger(amount) || amount < 0)
					fail(`the amount must be a whole number, 0 or more, not ${values[1]}`);
				info.startItems.push({ name: String(values[0]), amount, file: def.file, line: property.line });
				break;
			}
			case "player.weaponslot":
			{
				const slot = Number(values[0]);
				if (!Number.isInteger(slot) || slot < 0 || slot >= WEAPON_SLOT_COUNT)
					fail(`the slot must be between 0 and ${WEAPON_SLOT_COUNT - 1}, not ${values[0]}`);
				info.weaponSlots[slot] = { weapons: values.slice(1).map(String), file: def.file, line: property.line };
				break;
			}
			default:
				info.properties.set(property.name.toLowerCase(), values);
		}
	}

	for (const flag of def.flags)
		info.flags.set(flag.name.toLowerCase().replace(/^[a-z]+\./, ""), flag.on);

	compileFunctions(def, info, options, warnings);
	compileStates(def, info, parent, constantContext, options, warnings);
	checkReloadSequences(info);
	checkEndlessLoops(info);
	checkJumpOffsets(def, info);
	return info;
}

/** DECORATE's numbered jumps (A_JumpIf(x, 2): two states on) have to land on the class's own states, not inherited ones. */
function checkJumpOffsets(def: ClassDef, info: ClassInfo): void
{
	const first = info.states.findIndex((state) => state.owner === def.name);
	for (const state of info.states)
	{
		if (state.owner !== def.name)
			continue;
		for (const call of state.actions)
		{
			for (const label of JUMP_LABELS[call.name.toLowerCase()]?.(call.args) ?? [])
			{
				if (label?.kind !== "number" || !Number.isInteger(label.value))
					continue;
				const target = state.index + label.value;
				if (target < first || target >= info.states.length)
					throw new DefsError(`${call.name}: jumping ${label.value} states from here goes past the ${label.value < 0 ? "first" : "last"} state`, def.file, call.line);
			}
		}
	}
}

/** Actions that can move the weapon to another state right away; any other 0-tic loop never ends. */
const JUMPING = new Set(["a_jump", "a_jumpif", "a_jumpifnoammo", "a_refire", "a_dryrefire", "a_checkreloaddone", "a_raise", "a_lower", "resolvestate"]);

/**
 * 0-tic states that lead back to themselves, with nothing in them that jumps away (an action we
 * don't implement does nothing, so it doesn't count), would run forever within one tic.
 */
function checkEndlessLoops(info: ClassInfo): void
{
	const zero = (index: number) => index !== STOP && info.states[index]!.tics === 0;
	const checked = new Set<number>();
	for (const start of info.states)
	{
		const path: number[] = [];
		let index = start.index;
		while (zero(index) && !checked.has(index) && !path.includes(index))
		{
			path.push(index);
			index = info.states[index]!.next;
		}
		const loop = path.includes(index) ? path.slice(path.indexOf(index)) : [];
		for (const i of path)
			checked.add(i);
		if (loop.length > 0 && !loop.some((i) => allCalls(info, info.states[i]!.actions).some((call) => JUMPING.has(call.name.toLowerCase()))))
		{
			const state = info.states[loop[0]!]!;
			throw new DefsError(`'${info.name}': these 0-tic states loop forever, since nothing in them jumps away (Wait or Loop on a 0-tic frame?)`, state.file, state.line);
		}
	}
}

/** Every call a state makes, including the ones inside the action functions it uses. */
function allCalls(info: ClassInfo, calls: readonly ActionCall[], out: ActionCall[] = [], seen = new Set<string>()): ActionCall[]
{
	for (const call of calls)
	{
		out.push(call);
		const key = call.name.toLowerCase();
		const fn = info.functions.get(key);
		if (fn && !seen.has(key))
		{
			seen.add(key);
			allCalls(info, fn.body, out, seen);
		}
	}
	return out;
}

/** Which arguments of a jumping action are state labels. */
const JUMP_LABELS: Record<string, (args: readonly (Expr | null)[]) => readonly (Expr | null)[]> = {
	a_jump: (args) => args.slice(1),
	a_jumpif: (args) => args.slice(1, 2),
	a_jumpifnoammo: (args) => args.slice(0, 1),
	a_refire: (args) => args.slice(0, 1),
};

/**
 * RRWM's rule: a reload that loads with A_ReloadOneRound has started a sequence, and only
 * A_CheckReloadDone ends it. One that gets back to Ready without it stays "in a reload" and
 * refuses the next one. Firing ends a sequence too, so A_ReFire's way into Fire is fine.
 */
function checkReloadSequences(info: ClassInfo): void
{
	const ready = info.labels.get("ready");
	if (ready === undefined)
		return;
	const calls = info.states.map((state) => allCalls(info, state.actions));
	const makes = (index: number, name: string) => calls[index]!.some((call) => call.name.toLowerCase() === name);
	const successors = (index: number): number[] =>
	{
		const next = [info.states[index]!.next];
		for (const call of calls[index]!)
		{
			for (const label of JUMP_LABELS[call.name.toLowerCase()]?.(call.args) ?? [])
			{
				const target = label?.kind === "string" ? info.labels.get(label.value.toLowerCase())
					: label?.kind === "number" && label.value !== 0 ? index + label.value : undefined;
				if (target !== undefined)
					next.push(target);
			}
		}
		return next;
	};

	for (const start of info.states)
	{
		if (!makes(start.index, "a_reloadoneround") || makes(start.index, "a_checkreloaddone"))
			continue;
		const seen = new Set<number>();
		const queue = successors(start.index);
		while (queue.length > 0)
		{
			const index = queue.pop()!;
			if (index === STOP || seen.has(index) || makes(index, "a_checkreloaddone"))
				continue;
			if (index === ready)
				throw new DefsError(`'${info.name}': this A_ReloadOneRound can reach Ready without passing A_CheckReloadDone, so the reload never ends; call A_CheckReloadDone before going back to Ready`, start.file, start.line);
			seen.add(index);
			queue.push(...successors(index));
		}
	}
}

function compileFunctions(def: ClassDef, info: ClassInfo, options: CompileOptions, warnings: string[]): void
{
	const fail = (message: string, line: number): never =>
	{
		throw new DefsError(message, def.file, line);
	};

	const own = new Set<string>();
	for (const fn of def.functions)
	{
		const key = fn.name.toLowerCase();
		if (own.has(key))
			fail(`'${def.name}' already has a function called '${fn.name}'`, fn.line);
		if (options.knownActions?.has(key))
			fail(`'${fn.name}' is the name of a built-in action`, fn.line);
		own.add(key);
		info.functions.set(key, { ...fn, owner: def.name, file: def.file });
	}

	for (const fn of def.functions)
	{
		const params = new Set(fn.params.map((p) => p.name.toLowerCase()));
		for (const param of fn.params)
		{
			if (param.fallback)
				checkNames(param.fallback, new Set(), options, (message) => fail(`default for '${param.name}': ${message}`, param.line));
		}
		for (const call of fn.body)
		{
			checkCall(call, info, options, warnings, def.file);
			for (const arg of call.args)
			{
				if (arg)
					checkNames(arg, params, options, (message) => fail(`${call.name}: ${message}`, call.line));
			}
		}
	}

	// A function that ends up calling itself would never finish. Overrides can make new cycles, so
	// every class checks its own view.
	const done = new Set<string>();
	const visit = (fn: FunctionInfo, path: string[]) =>
	{
		const key = fn.name.toLowerCase();
		if (path.includes(key))
		{
			const cycle = [...path.slice(path.indexOf(key)), key].map((name) => info.functions.get(name)!.name);
			throw new DefsError(`'${fn.name}' calls itself (${cycle.join(" -> ")}), so it would never finish`, fn.file, fn.line);
		}
		if (done.has(key))
			return;
		for (const call of fn.body)
		{
			const callee = info.functions.get(call.name.toLowerCase());
			if (callee)
				visit(callee, [...path, key]);
		}
		done.add(key);
	};
	for (const fn of info.functions.values())
		visit(fn, []);
}

/** Warns about unimplemented actions; a call to an action function must pass what it needs. */
function checkCall(call: ActionCall, info: ClassInfo, options: CompileOptions, warnings: string[], file: string): void
{
	const fail = (message: string): never =>
	{
		throw new DefsError(message, file, call.line);
	};
	const key = call.name.toLowerCase();
	const fn = info.functions.get(key);
	const known = options.knownActions?.get(key);
	if (!fn && options.knownActions && !options.knownActions.has(key))
	{
		warnings.push(`${file}:${call.line}: '${call.name}' isn't implemented yet; it will do nothing`);
		return;
	}

	// Without the list of actions (compiling only for the player classes, say), built-in actions'
	// parameters aren't known, and nothing will run them.
	if (call.names && (fn || options.knownActions))
	{
		const signature = fn ? { params: fn.params.map((p) => p.name), required: fn.params.filter((p) => !p.fallback).length } : known;
		if (!signature)
			fail(`'${call.name}' doesn't take named arguments here; pass them in order`);
		placeNamedArguments(call, signature!, fail);
	}

	// UZDoom's argument order; the other way round, the jump never happens.
	if (key === "a_jump" && call.args[0]?.kind === "string")
		fail(`A_Jump takes the chance first, then the labels: A_Jump(256, "${call.args[0].value}")`);
	if (!fn)
		return;
	if (call.args.length > fn.params.length)
		fail(`'${fn.name}' takes ${fn.params.length} argument${fn.params.length === 1 ? "" : "s"}, not ${call.args.length}`);
	const missing = fn.params.find((p, i) => !p.fallback && !call.args[i]);
	if (missing)
		fail(`'${fn.name}' needs a value for '${missing.name}'`);
}

/**
 * ZScript's rules for named arguments (UZDoom's FxVMFunctionCall): only optional parameters can
 * be named, only once the required ones are passed, in the order they're declared, and plain
 * arguments after one carry on from there. Skipped parameters get their defaults.
 */
function placeNamedArguments(call: ActionCall, signature: ActionSignature, fail: (message: string) => never): void
{
	const placed: (Expr | null)[] = [];
	let index = 0;
	call.args.forEach((arg, i) =>
	{
		const name = call.names![i];
		if (name)
		{
			const at = signature.params.findIndex((param) => param.toLowerCase() === name.toLowerCase());
			if (at < 0)
				fail(`'${call.name}' has no parameter called '${name}' (it has ${signature.params.join(", ") || "none"})`);
			if (at < signature.required || index < signature.required)
				fail(`'${name}': named arguments can only come after the required ones (${signature.params.slice(0, signature.required).join(", ")}), passed in order`);
			if (at < index)
				fail(`'${name}' comes before an argument already passed; named arguments go in the order the parameters do (${signature.params.join(", ")})`);
			index = at;
		}
		if (index >= signature.params.length && !signature.varargs)
			fail(`too many arguments for '${call.name}'`);
		placed[index++] = arg;
	});
	call.args = Array.from(placed, (arg) => arg ?? null);
	delete call.names;
}

/** Catches typos in names (a misspelled flag or parameter) at load time instead of mid-game. */
function checkNames(expr: Expr, params: ReadonlySet<string>, options: CompileOptions, fail: (message: string) => never): void
{
	switch (expr.kind)
	{
		case "name":
			if (options.constants && !params.has(expr.name.toLowerCase()) && !options.constants.has(expr.name.toUpperCase()) && !options.constants.has(expr.name))
				fail(`unknown name '${expr.name}'`);
			return;
		case "unary":
			checkNames(expr.operand, params, options, fail);
			return;
		case "binary":
			checkNames(expr.left, params, options, fail);
			checkNames(expr.right, params, options, fail);
			return;
		case "call":
			for (const arg of expr.args)
				checkNames(arg, params, options, fail);
			return;
	}
}

interface PendingGoto
{
	from: number | null;
	aliases: string[];
	item: Extract<StateItem, { type: "goto" }>;
}

function compileStates(
	def: ClassDef,
	info: ClassInfo,
	parent: ClassInfo | null,
	constantContext: { constant(name: string): Value | undefined; call(): undefined },
	options: CompileOptions,
	warnings: string[],
): void
{
	const fail = (message: string, line: number): never =>
	{
		throw new DefsError(message, def.file, line);
	};

	const ownLabels = new Map<string, number>();
	const gotos: PendingGoto[] = [];
	let pendingLabels: string[] = [];
	let loopTarget: number | null = null;
	let previous: number | null = null;

	const bindLabels = (target: number) =>
	{
		for (const name of pendingLabels)
			ownLabels.set(name.toLowerCase(), target);
		pendingLabels = [];
	};

	for (const item of def.states)
	{
		switch (item.type)
		{
			case "label":
				pendingLabels.push(item.name);
				break;

			case "frames":
			{
				let tics: number | Expr = item.tics;
				if (isConstant(item.tics))
				{
					const value = Number(evaluate(item.tics, constantContext));
					if (!Number.isInteger(value) || value < -1)
						fail(`duration must be a whole number of tics (or -1), not ${value}`, item.line);
					tics = value;
				}
				else if (item.tics.kind !== "call" || item.tics.name.toLowerCase() !== "random")
					fail("duration must be a number or random(min, max)", item.line);

				let offset: [number, number] | null = null;
				if (item.offset)
				{
					try
					{
						offset = [Number(evaluate(item.offset[0], constantContext)), Number(evaluate(item.offset[1], constantContext))];
					}
					catch (error)
					{
						fail(`Offset: ${(error as Error).message}`, item.line);
					}
				}

				for (const action of item.actions)
					checkCall(action, info, options, warnings, def.file);

				for (const frame of item.frames)
				{
					const index = info.states.length;
					info.states.push({
						index,
						sprite: item.sprite,
						frame,
						tics,
						bright: item.bright,
						offset,
						actions: item.actions,
						next: STOP,
						owner: def.name,
						file: def.file,
						line: item.line,
					});
					if (previous !== null)
						info.states[previous]!.next = index;
					if (pendingLabels.length > 0)
					{
						bindLabels(index);
						loopTarget = index;
					}
					previous = index;
				}
				break;
			}

			case "loop":
				if (previous === null || loopTarget === null)
					fail("Loop needs frames after a label to loop back to", item.line);
				if (pendingLabels.length > 0)
					fail(`label '${pendingLabels[0]}' is directly followed by Loop, which has nothing to loop`, item.line);
				info.states[previous!]!.next = loopTarget!;
				previous = null;
				break;

			case "wait":
				if (previous === null)
					fail("Wait needs a frame before it to repeat", item.line);
				info.states[previous!]!.next = previous!;
				previous = null;
				break;

			case "stop":
			case "fail":
				if (previous !== null)
					info.states[previous]!.next = STOP;
				for (const name of pendingLabels)
					ownLabels.set(name.toLowerCase(), STOP);
				pendingLabels = [];
				previous = null;
				break;

			case "goto":
				gotos.push({ from: previous, aliases: pendingLabels, item });
				pendingLabels = [];
				previous = null;
				break;
		}
	}

	if (pendingLabels.length > 0)
		fail(`label '${pendingLabels[0]}' has no frames after it`, def.states[def.states.length - 1]?.line ?? def.line);
	if (previous !== null)
		warnings.push(`${def.file}:${info.states[previous]!.line}: states end without Stop, Loop, Wait or Goto; treating it as Stop`);

	for (const [name, index] of ownLabels)
		info.labels.set(name, index);

	// Gotos can name labels defined later, or aliases created by other Gotos, so resolve until stable.
	let unresolved = gotos;
	while (unresolved.length > 0)
	{
		const remaining: PendingGoto[] = [];
		for (const entry of unresolved)
		{
			const { item } = entry;
			const scope = item.scope?.toLowerCase() ?? null;
			let base: number | undefined;
			if (scope === null)
				base = info.labels.get(item.label.toLowerCase());
			else if (scope === "super")
			{
				if (!parent)
					fail(`'${def.name}' has no parent for Super::${item.label}`, item.line);
				base = parent!.labels.get(item.label.toLowerCase());
				if (base === undefined)
					fail(`parent '${parent!.name}' has no state '${item.label}'`, item.line);
			}
			else
				fail(`Goto ${item.scope}::${item.label}: only Super:: is supported`, item.line);

			if (base === undefined)
			{
				if (!ownLabelsPending(unresolved, item.label))
					fail(`Goto ${item.label}: no state with that label in '${def.name}' or its parents`, item.line);
				remaining.push(entry);
				continue;
			}

			const target = base === STOP ? STOP : base + item.offset;
			if (target !== STOP && target >= info.states.length)
				fail(`Goto ${item.label}+${item.offset} points past the last state`, item.line);
			if (entry.from !== null)
				info.states[entry.from]!.next = target;
			for (const alias of entry.aliases)
				info.labels.set(alias.toLowerCase(), target);
		}

		if (remaining.length === unresolved.length)
			fail(`Goto ${remaining[0]!.item.label} can't be resolved (labels pointing at each other?)`, remaining[0]!.item.line);
		unresolved = remaining;
	}
}

// A Goto can target a label that is itself only an alias from another Goto ("Deselect: Goto Super::Deselect").
function ownLabelsPending(gotos: PendingGoto[], label: string): boolean
{
	const lower = label.toLowerCase();
	return gotos.some((g) => g.aliases.some((a) => a.toLowerCase() === lower));
}

export function findState(info: ClassInfo, label: string): number | undefined
{
	return info.labels.get(label.toLowerCase());
}

export function isDescendant(info: ClassInfo, ancestor: string): boolean
{
	const lower = ancestor.toLowerCase();
	for (let current: ClassInfo | null = info; current; current = current.parent)
	{
		if (current.name.toLowerCase() === lower)
			return true;
	}
	return false;
}
