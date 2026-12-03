// Writes TrenchBroom entity definitions (.fgd) for the item classes in DECORATE, so a new item
// shows up in TrenchBroom's entity list without editing the .fgd by hand. SlopStoppers.fgd
// @includes the result (Actors.fgd). Each entry gets the class's size (Radius, Height), a short
// description of what it does, and its MODELDEF model, so it looks like itself in the editor.
import { ClassInfo } from "../defs/compile";
import { frameKey, ModelDef } from "../defs/modeldef";
import { UNITS_PER_METER } from "../sim/movement";
import { GameData } from "./gamedata";
import { itemKind, itemSize } from "./items";

/** Where the file goes, from the project root. */
export const ACTORS_FGD = "tools/trenchbroom/SlopStoppers/Actors.fgd";

const COLORS: Record<string, string> = {
	health: "220 60 60",
	armor: "60 200 90",
	armorbonus: "60 200 90",
	ammo: "230 190 60",
	backpack: "230 190 60",
};

export function actorsFgd(game: GameData, models: readonly ModelDef[]): string
{
	const lines = [
		"// Made from the DECORATE files by src/shared/game/fgd.ts: one entity per item class with a",
		"// Spawn state. Don't edit it; npm run dev rewrites it whenever DECORATE or MODELDEF change,",
		"// and so does npm run build. In TrenchBroom, File > Reload Entity Definitions picks it up.",
		"",
	];
	for (const info of game.classes.values())
	{
		const kind = itemKind(info);
		if (info.file === "<builtin>" || !(kind in COLORS) || !hasSpawn(info))
			continue;
		const { radius, height } = itemSize(info);
		const r = round(radius * UNITS_PER_METER);
		const h = round(height * UNITS_PER_METER);
		const model = modelFor(info, models);
		const modelPart = model ? ` model({ "path": "${model.path}", "scale": ${round(model.scale * UNITS_PER_METER)} })` : "";
		lines.push(
			`@PointClass size(-${r} -${r} 0, ${r} ${r} ${h}) color(${COLORS[kind]})${modelPart} = ${info.name} : "${describe(info, kind, game).replace(/"/g, "'")}" [`,
			`\tangle(integer) : "Facing (degrees; 0 faces east, 90 north)" : 0`,
			"]",
			"",
		);
	}
	return lines.join("\n");
}

function hasSpawn(info: ClassInfo): boolean
{
	const spawn = info.labels.get("spawn");
	return spawn !== undefined && spawn >= 0;
}

function number(info: ClassInfo, name: string, fallback: number): number
{
	const value = Number(info.properties.get(name)?.[0] ?? fallback);
	return Number.isFinite(value) ? value : fallback;
}

/** "Small Health: +10 health, up to the player's max": the Tag, then what it does. */
function describe(info: ClassInfo, kind: string, game: GameData): string
{
	const tag = String(info.properties.get("tag")?.[0] ?? info.name);
	switch (kind)
	{
		case "health":
		{
			const max = number(info, "inventory.maxamount", 0);
			return `${tag}: +${number(info, "inventory.amount", 1)} health, up to ${max > 0 ? max : "the player's max"}`;
		}
		case "armor":
			return `${tag}: ${number(info, "armor.saveamount", 0)} armor, absorbs ${number(info, "armor.savepercent", 0)}%`;
		case "armorbonus":
			return `${tag}: +${number(info, "armor.saveamount", 0)} armor, up to ${number(info, "armor.maxsaveamount", 0)}`;
		case "ammo":
			return `${tag}: ${number(info, "inventory.amount", 1)} rounds`;
		case "backpack":
		{
			const ammo = [...game.classes.values()].filter((c) => c.parent?.name.toLowerCase() === "ammo" && number(c, "ammo.backpackamount", 0) > 0);
			return `${tag}: ammo for every gun (${ammo.map((c) => `${number(c, "ammo.backpackamount", 0)} ${c.name}`).join(", ")})`;
		}
		default:
			return tag;
	}
}

/** The model MODELDEF shows for the class's Spawn frame, as TrenchBroom wants it: a path from the game folder, and a scale in map units. */
function modelFor(info: ClassInfo, models: readonly ModelDef[]): { path: string; scale: number } | null
{
	const state = info.states[info.labels.get("spawn")!];
	if (!state)
		return null;
	const key = frameKey(state.sprite, state.frame);
	for (const def of models)
	{
		const binding = def.className.toLowerCase() === info.name.toLowerCase() ? def.frames.get(key) : undefined;
		const file = binding && binding.modelIndex >= 0 ? def.models.get(binding.modelIndex) : undefined;
		if (file)
			return { path: `${def.path ? def.path + "/" : ""}${file}`, scale: def.scale[0] };
	}
	return null;
}

function round(value: number): number
{
	return Math.round(value * 1000) / 1000;
}
