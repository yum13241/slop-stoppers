// Turns parsed classes into flat state tables the sim can step through, the same way GZDoom
// does: every frame letter becomes its own state, and Loop/Wait/Goto become "next" indices.
import { ActionCall, ClassDef, DecorateItem, StateItem, parseDecorate } from "./decorate";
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
	file: string;
	line: number;
}

export interface CompileResult
{
	classes: Map<string, ClassInfo>;
	warnings: string[];
}

export interface CompileOptions
{
	/** Action names the sim implements (any case). Unknown ones are warnings, so pasted GZDoom code still loads. */
	knownActions?: ReadonlySet<string>;
	/** Named constants usable in Offset() and property values. */
	constants?: ReadonlyMap<string, Value>;
}

// These exist before any game file loads; LightDone is there because so much GZDoom code jumps to it.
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
Actor Health : Inventory {}
Actor Powerup : Inventory {}
Actor PlayerPawn : Actor {}
`;

const KIND_PARENTS: Record<string, string> = {
	actor: "Actor",
	weapon: "Weapon",
	ammo: "Ammo",
	armor: "Armor",
	health: "Health",
	powerup: "Powerup",
	inventory: "Inventory",
};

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
		const parentName = def.parent ?? (key === "actor" ? null : KIND_PARENTS[def.kind] ?? "Actor");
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

	return { classes, warnings };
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
		file: def.file,
		line: def.line,
	};

	for (const property of def.properties)
	{
		try
		{
			info.properties.set(property.name.toLowerCase(), property.values.map((v) => evaluate(v, propertyContext)));
		}
		catch (error)
		{
			throw new DefsError(`property ${property.name}: ${(error as Error).message}`, def.file, property.line);
		}
	}

	for (const flag of def.flags)
		info.flags.set(flag.name.toLowerCase().replace(/^[a-z]+\./, ""), flag.on);

	compileStates(def, info, parent, constantContext, options, warnings);
	return info;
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

				if (options.knownActions)
				{
					for (const action of item.actions)
					{
						if (!options.knownActions.has(action.name.toLowerCase()))
							warnings.push(`${def.file}:${action.line}: '${action.name}' isn't implemented yet; it will do nothing`);
					}
				}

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
