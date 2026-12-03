// Writes docs/decorate-reference.md: every DECORATE action, property, flag and constant this engine
// understands. Actions and constants come from the weapon code (src/shared/sim/weapons.ts), the
// rest from src/shared/defs/reference.ts. Run by `npm run reference`; tests/reference.test.ts
// fails when the file is out of date.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ACTION_NOTES, DECORATE_FLAGS, DECORATE_PROPERTIES, PropertyDoc } from "../src/shared/defs/reference";
import { KNOWN_WEAPON_ACTIONS, WEAPON_ACTION_NAMES, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

export const REFERENCE_PATH = "docs/decorate-reference.md";

/** Table cells can't hold a raw pipe. */
const cell = (text: string) => text.replace(/\|/g, "\\|");

function propertyTable(rows: readonly PropertyDoc[], withArgs: boolean): string[]
{
	const lines = withArgs
		? ["| Property | Value | Left out | What it does |", "|---|---|---|---|"]
		: ["| Flag | Left out | What it does |", "|---|---|---|"];
	for (const row of rows)
		lines.push(withArgs
			? `| \`${row.name}\` | ${cell(row.args)} | ${cell(row.fallback)} | ${cell(row.about)} |`
			: `| \`${row.name}\` | ${cell(row.fallback)} | ${cell(row.about)} |`);
	return lines;
}

export function makeDecorateReference(): string
{
	const notes = new Map(Object.entries(ACTION_NOTES).map(([name, note]) => [name.toLowerCase(), note]));
	const out = [
		"# DECORATE reference",
		"",
		"Everything in DECORATE that this engine does something with. It's written by `npm run reference`",
		"from the code (`src/shared/sim/weapons.ts` and `src/shared/defs/reference.ts`), so don't edit it",
		"by hand; the tests fail when it's out of date. How the dialect works (classes, states, named",
		"arguments, action functions) is in the README's DECORATE section.",
		"",
		"Other properties and flags are accepted and ignored, so UZDoom code can be pasted in. Other",
		"actions do nothing too, with a warning (in the browser console and the tests).",
		"",
		"## Actions",
		"",
		"Weapon state actions. Parameter names are UZDoom's (from its ZScript), for named arguments;",
		"the ones in brackets can be left out. Notes say where it isn't UZDoom's or works differently.",
		"",
		"| Action | Parameters | Notes |",
		"|---|---|---|",
	];
	const actions = [...KNOWN_WEAPON_ACTIONS].map(([lower, signature]) => ({ name: WEAPON_ACTION_NAMES.get(lower) ?? lower, lower, signature }))
		.sort((a, b) => a.name.localeCompare(b.name));
	for (const { name, lower, signature } of actions)
	{
		const params = signature === null
			? "(in order)"
			: signature.params.map((param, i) => (i < signature.required ? param : `[${param}]`)).join(", ") + (signature.varargs ? ", ..." : "");
		out.push(`| \`${name}\` | ${params ? `\`${cell(params)}\`` : "none"} | ${cell(notes.get(lower) ?? "")} |`);
	}
	out.push("", "## Properties", "", ...propertyTable(DECORATE_PROPERTIES, true), "", "## Flags", "", ...propertyTable(DECORATE_FLAGS, false));
	out.push("", "## Constants", "", "Same values as UZDoom, so pasted code keeps working.", "");
	const groups = new Map<string, string[]>();
	for (const [name, value] of WEAPON_CONSTANTS)
	{
		const prefix = name.includes("_") ? name.slice(0, name.indexOf("_")) : name;
		groups.set(prefix, [...(groups.get(prefix) ?? []), `\`${name}\` ${String(value)}`]);
	}
	for (const [prefix, entries] of groups)
		out.push(`- **${prefix}**: ${entries.join(", ")}`);
	out.push("");
	return out.join("\n");
}

/** Rewrites the reference if it changed. True if it wrote. */
export function writeDecorateReference(root: string): boolean
{
	const path = join(root, REFERENCE_PATH);
	const text = makeDecorateReference();
	if (existsSync(path) && readFileSync(path, "utf8") === text)
		return false;
	writeFileSync(path, text);
	return true;
}
