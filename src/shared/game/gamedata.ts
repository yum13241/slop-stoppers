// The game's definitions as the simulation needs them: DECORATE's classes plus MAPINFO. The room,
// the page and the tests all load them through here, so they can't drift apart.
import { ClassInfo, compileClasses, FileReader, isDescendant, loadDecorate } from "../defs/compile";
import { DefsError } from "../defs/lexer";
import { loadMapInfo, MapEntry, MapInfo } from "../defs/mapinfo";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../sim/weapons";
import { loadoutPrimaries } from "./loadout";

export interface GameData
{
	classes: Map<string, ClassInfo>;
	mapInfo: MapInfo;
	/** gameinfo's PlayerClasses, in order: the first is the default, and M cycles through them. */
	playerClasses: ClassInfo[];
	warnings: string[];
}

/** Reads decorate.txt and mapinfo.txt (and what they include) from the game folder. */
export async function loadGameData(read: FileReader): Promise<GameData>
{
	const { classes, warnings } = compileClasses(await loadDecorate("decorate.txt", read), { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS });
	const mapInfo = await loadMapInfo("mapinfo.txt", read);
	return makeGameData(classes, mapInfo, warnings);
}

/** Checks MAPINFO against the classes. Without PlayerClasses, every PlayerPawn class is playable. */
export function makeGameData(classes: Map<string, ClassInfo>, mapInfo: MapInfo, warnings: string[] = []): GameData
{
	let playerClasses: ClassInfo[];
	if (mapInfo.playerClasses.length > 0)
	{
		playerClasses = mapInfo.playerClasses.map((entry) =>
		{
			const info = classes.get(entry.name.toLowerCase());
			if (!info)
				throw new DefsError(`PlayerClasses: there's no class called '${entry.name}'`, entry.file, entry.line);
			if (!isDescendant(info, "PlayerPawn"))
				throw new DefsError(`PlayerClasses: '${info.name}' isn't a PlayerPawn`, entry.file, entry.line);
			return info;
		});
	}
	else
		playerClasses = [...classes.values()].filter((info) => info.root === "playerpawn" && info.name !== "PlayerPawn");
	if (playerClasses.length === 0)
		throw new Error("there are no player classes: define a PlayerPawn in DECORATE");
	return { classes, mapInfo, playerClasses, warnings: [...warnings, ...mapInfo.warnings] };
}

/** A MAPINFO map by its lump name, any case. */
export function findMap(game: GameData, lump: string): MapEntry | undefined
{
	const lower = lump.toLowerCase();
	return game.mapInfo.maps.find((map) => map.lump.toLowerCase() === lower);
}

/** The map played when none is asked for (or the one asked for isn't listed): MAPINFO's first. */
export function defaultMap(game: GameData): MapEntry
{
	const first = game.mapInfo.maps[0];
	if (!first)
		throw new Error("mapinfo.txt lists no maps: add a map block for at least one");
	return first;
}

/** Where a map's file is, relative to the game folder. */
export function mapPath(lump: string): string
{
	return `maps/${lump.toLowerCase()}.map`;
}

/** Every weapon any player class starts with or offers as a primary, for loading their models ahead of time. */
export function startingWeapons(game: GameData): string[]
{
	const names = new Set<string>();
	for (const player of game.playerClasses)
	{
		for (const info of loadoutPrimaries(game, player))
			names.add(info.name);
		for (const item of player.startItems)
		{
			const info = game.classes.get(item.name.toLowerCase());
			if (info?.root === "weapon")
				names.add(info.name);
		}
	}
	return [...names];
}
