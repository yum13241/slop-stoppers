// A MAPINFO dialect: UZDoom's new (ZMAPINFO) format, with the parts this game uses so far.
//
//   include "mapinfo/maps.txt"
//
//   gameinfo
//   {
//   	PlayerClasses = "SS_PlayerHybrid", "SS_Player"
//   }
//
//   map range "Firing Range"
//   {
//   }
//
// gameinfo's PlayerClasses are the classes players can pick, the first being the default, and
// AddPlayerClasses adds to the list. UZDoom wants the names quoted; here quotes are optional. Each map block names a map in maps/ (without .map) and gives
// it a title; only maps listed here can be played in rooms. A map block takes UZDoom's fake contrast
// settings: vertwallshade = N, horizwallshade = N (halved, as UZDoom does) and evenlighting (none);
// smoothlighting is accepted, since ours is always smooth. Blocks UZDoom has that we don't use yet
// (episode, cluster, skill, ...) and properties we don't know are skipped with a warning, so UZDoom
// MAPINFO pasted in still loads.
import { Value } from "./expr";
import { DefsError, Token, TokenStream, describe, tokenize } from "./lexer";
import { FileReader } from "./compile";

export interface MapInfoName
{
	name: string;
	file: string;
	line: number;
}

/**
 * Fake contrast, as UZDoom's MAPINFO sets it: light levels added to walls running east-west
 * (horiz) and north-south (vert) on the map, with angled walls in between.
 */
export interface WallShade
{
	horiz: number;
	vert: number;
}

/** UZDoom's defaults (WallHorizLight and WallVertLight in g_mapinfo.cpp). */
export const DEFAULT_WALL_SHADE: WallShade = { horiz: -8, vert: 8 };

export interface MapEntry
{
	/** The map's file in maps/, without .map, as written. Matched without regard to case. */
	lump: string;
	/** The title players see; the lump when there's none. */
	title: string;
	wallShade: WallShade;
	/** Properties we don't use yet, kept for later. */
	properties: Map<string, Value[]>;
	file: string;
	line: number;
}

export interface MapInfo
{
	playerClasses: MapInfoName[];
	/** In the order they were first defined; a later block for the same map replaces it. */
	maps: MapEntry[];
	warnings: string[];
}

/** UZDoom blocks we skip whole. Most take a name or number before the braces. */
const SKIPPED_BLOCKS = new Set([
	"episode", "cluster", "skill", "intermission", "automap", "automap_overlay", "doomednums", "spawnnums",
	"conversationids", "damagetype", "defaultmap", "adddefaultmap", "gamedefaults",
]);
/** UZDoom keywords with no block at all. */
const SKIPPED_WORDS = new Set(["clearepisodes", "clearskills"]);

/** Parses a root file and everything it includes. */
export async function loadMapInfo(rootPath: string, read: FileReader): Promise<MapInfo>
{
	const info: MapInfo = { playerClasses: [], maps: [], warnings: [] };
	const visiting = new Set<string>();

	const visit = async (path: string, from: Token | null) =>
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
		for (const include of parseInto(info, source, path))
			await visit(include.path, include.from);
		visiting.delete(path);
	};

	await visit(rootPath, null);
	return info;
}

/** Parses one file's text into info; returns its includes, to be read in order after it. */
export function parseMapInfo(source: string, file: string, info: MapInfo = { playerClasses: [], maps: [], warnings: [] }): MapInfo
{
	const includes = parseInto(info, source, file);
	if (includes.length > 0)
		throw new DefsError("include needs loadMapInfo, which can read files", file, includes[0]!.from.line);
	return info;
}

function parseInto(info: MapInfo, source: string, file: string): { path: string; from: Token }[]
{
	const stream = new TokenStream(tokenize(source, file));
	const includes: { path: string; from: Token }[] = [];

	while (!stream.atEnd())
	{
		const keyword = stream.peek();
		if (keyword.kind !== "ident")
			stream.fail(`expected gameinfo, map or include but found ${describe(keyword)}`);
		stream.next();
		const word = keyword.text.toLowerCase();

		if (word === "include")
		{
			includes.push({ path: resolvePath(readPath(stream)), from: keyword });
			continue;
		}
		if (word === "gameinfo")
		{
			parseBlock(stream, (name, values, at) =>
			{
				const key = name.toLowerCase();
				if (key === "playerclasses" || key === "addplayerclasses")
				{
					// PlayerClasses starts the list over; AddPlayerClasses adds to it.
					if (key === "playerclasses")
						info.playerClasses = [];
					for (const value of values)
					{
						if (typeof value !== "string")
							return stream.fail(`${name}: expected class names, not ${value}`, at);
						info.playerClasses.push({ name: value, file, line: at.line });
					}
					return;
				}
				info.warnings.push(`${file}:${at.line}: gameinfo property '${name}' isn't used yet; ignored`);
			});
			continue;
		}
		if (word === "map")
		{
			parseMap(stream, info, file, keyword);
			continue;
		}
		if (SKIPPED_WORDS.has(word))
		{
			info.warnings.push(`${file}:${keyword.line}: '${keyword.text}' isn't used yet; ignored`);
			continue;
		}
		if (SKIPPED_BLOCKS.has(word))
		{
			info.warnings.push(`${file}:${keyword.line}: '${keyword.text}' blocks aren't used yet; skipped`);
			while (!stream.isPunct("{"))
			{
				if (stream.atEnd())
					stream.fail(`'${keyword.text}' is missing its block`, keyword);
				stream.next();
			}
			skipBlock(stream);
			continue;
		}
		stream.fail(`unknown MAPINFO keyword '${keyword.text}'`, keyword);
	}
	return includes;
}

function parseMap(stream: TokenStream, info: MapInfo, file: string, keyword: Token): void
{
	const lumpToken = stream.peek();
	if (lumpToken.kind !== "ident" && lumpToken.kind !== "string" && lumpToken.kind !== "number")
		stream.fail(`map needs the map's file name (without .map) but found ${describe(lumpToken)}`);
	stream.next();
	const lump = lumpToken.text;
	if (!/^[\w-]+$/.test(lump))
		stream.fail(`map names can only use letters, digits, '_' and '-', not '${lump}'`, lumpToken);

	let title = lump;
	if (stream.acceptWord("lookup"))
		info.warnings.push(`${file}:${keyword.line}: map ${lump}: LANGUAGE lookups aren't supported; the title is the lookup name`);
	if (stream.peek().kind === "string")
		title = stream.next().text;

	const properties = new Map<string, Value[]>();
	const wallShade = { ...DEFAULT_WALL_SHADE };
	parseBlock(stream, (name, values, at) =>
	{
		const key = name.toLowerCase();
		// As UZDoom reads them: half the number, cut to a whole one, in -128 to 127.
		const shade = () =>
		{
			if (values.length !== 1 || typeof values[0] !== "number")
				stream.fail(`${name} takes one number`, at);
			return Math.max(-128, Math.min(127, Math.trunc(values[0] as number / 2)));
		};
		if (key === "vertwallshade")
			wallShade.vert = shade();
		else if (key === "horizwallshade")
			wallShade.horiz = shade();
		else if (key === "evenlighting")
			wallShade.horiz = wallShade.vert = 0;
		else if (key !== "smoothlighting")
		{
			properties.set(key, values);
			info.warnings.push(`${file}:${at.line}: map ${lump}: property '${name}' isn't used yet; ignored`);
		}
	});

	const entry: MapEntry = { lump, title, wallShade, properties, file, line: keyword.line };
	const existing = info.maps.findIndex((map) => map.lump.toLowerCase() === lump.toLowerCase());
	if (existing >= 0)
		info.maps[existing] = entry;
	else
		info.maps.push(entry);
}

/**
 * A { } block of properties: "Name = value, value" or a bare "Name". Values are strings, numbers
 * or words (true, false); a value list ends where no comma follows, so no line breaks are needed.
 */
function parseBlock(stream: TokenStream, property: (name: string, values: Value[], at: Token) => void): void
{
	stream.expectPunct("{");
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail("this block is missing its closing '}'");
		const name = stream.expectIdent("a property name");
		const values: Value[] = [];
		if (stream.acceptPunct("="))
		{
			do
				values.push(readValue(stream));
			while (stream.acceptPunct(","));
		}
		property(name.text, values, name);
	}
}

function readValue(stream: TokenStream): Value
{
	const token = stream.peek();
	if (token.kind === "punct" && token.text === "-" && stream.peek(1).kind === "number")
	{
		stream.next();
		return -stream.next().value;
	}
	switch (token.kind)
	{
		case "string":
			stream.next();
			return token.text;
		case "number":
			stream.next();
			return token.value;
		case "ident":
			stream.next();
			return token.text.toLowerCase() === "true" ? true : token.text.toLowerCase() === "false" ? false : token.text;
		default:
			return stream.fail(`expected a value but found ${describe(token)}`);
	}
}

function skipBlock(stream: TokenStream): void
{
	const open = stream.expectPunct("{");
	let depth = 1;
	while (depth > 0)
	{
		if (stream.atEnd())
			stream.fail("this block is missing its closing '}'", open);
		const token = stream.next();
		if (token.kind === "punct" && token.text === "{")
			depth++;
		else if (token.kind === "punct" && token.text === "}")
			depth--;
	}
}

/** include takes a quoted path, or (as in UZDoom) an unquoted one: everything up to the next space. */
function readPath(stream: TokenStream): string
{
	const first = stream.peek();
	if (first.kind === "string")
		return stream.next().text;
	if (!stream.onSameLine())
		stream.fail("include needs a file name");
	let path = "";
	let end = first.column;
	while (stream.onSameLine() && stream.peek().column === end && stream.peek().kind !== "string")
	{
		const token = stream.next();
		path += token.text;
		end = token.column + token.text.length;
	}
	return path;
}

/** Like UZDoom, include paths start at the game folder (the pk3's root), not the including file's folder. */
function resolvePath(include: string): string
{
	const parts: string[] = [];
	for (const part of include.split("/"))
	{
		if (part === "..")
			parts.pop();
		else if (part !== "." && part !== "")
			parts.push(part);
	}
	return parts.join("/");
}
