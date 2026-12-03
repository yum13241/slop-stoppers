import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACTION_NOTES, DECORATE_FLAGS, DECORATE_PROPERTIES } from "../src/shared/defs/reference";
import { KNOWN_WEAPON_ACTIONS } from "../src/shared/sim/weapons";
import { makeDecorateReference, REFERENCE_PATH } from "../tools/make-reference";

const root = join(__dirname, "..");

/** Every .ts file under src, with its text. */
function sources(dir = join(root, "src")): { path: string; text: string }[]
{
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
	{
		const path = join(dir, entry.name);
		if (entry.isDirectory())
			return sources(path);
		return entry.name.endsWith(".ts") && entry.name !== "reference.ts" ? [{ path, text: readFileSync(path, "utf8") }] : [];
	});
}

/** The DECORATE properties the code reads, lowercase, as ClassInfo.properties stores them. */
function propertiesRead(): Set<string>
{
	const found = new Set<string>();
	for (const { path, text } of sources())
	{
		for (const match of text.matchAll(/"((?:weapon|player|inventory|ammo|armor)\.[a-z0-9]+)"/g))
			found.add(match[1]!);
		if (/properties\.get\("tag"\)/.test(text))
			found.add("tag");
		// moveParams() builds its names: get("maxspeed", ...) reads Player.MaxSpeed.
		if (path.endsWith(join("sim", "movement.ts")))
			for (const match of text.matchAll(/\b(?:get|meters)\("([a-z0-9]+)"/g))
				found.add(`player.${match[1]}`);
	}
	return found;
}

/** The flags the code reads, as ClassInfo.flags stores them (lowercase, without the prefix). */
function flagsRead(): Set<string>
{
	const found = new Set<string>();
	for (const { text } of sources())
		for (const match of text.matchAll(/flags\.get\("([a-z0-9]+)"\)/g))
			found.add(match[1]!);
	return found;
}

describe("the DECORATE reference", () =>
{
	it(`is up to date (npm run reference rewrites ${REFERENCE_PATH})`, () =>
	{
		expect(readFileSync(join(root, REFERENCE_PATH), "utf8")).toBe(makeDecorateReference());
	});

	it("lists every property the code reads, and only those", () =>
	{
		const listed = DECORATE_PROPERTIES.map((property) => property.name.toLowerCase());
		expect(new Set(listed).size).toBe(listed.length);
		expect([...propertiesRead()].sort()).toEqual([...listed].sort());
	});

	it("lists every flag the code reads, and only those", () =>
	{
		const listed = DECORATE_FLAGS.map((flag) => flag.name.toLowerCase().replace(/^\+[a-z]+\./, ""));
		expect([...flagsRead()].sort()).toEqual([...listed].sort());
	});

	it("only has notes for actions that exist", () =>
	{
		for (const name of Object.keys(ACTION_NOTES))
			expect(KNOWN_WEAPON_ACTIONS.has(name.toLowerCase()), name).toBe(true);
	});
});
