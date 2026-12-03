// A map as the game uses it: solid brushes (the server collides and traces against them, the
// client draws them), plus spawn spots, loaded from a .map file (loadMap).
import { UNITS_PER_METER } from "../sim/movement";
import { Brush, BrushSide, makeBrush, planeFromPoints } from "../world/brush";
import { MapEntity, MapPoint, parseMap } from "../world/mapfile";
import { World } from "../world/world";

export interface SpawnSpot
{
	/** Feet, in meters. */
	x: number;
	y: number;
	z: number;
	/** Radians, three.js convention: 0 looks down -Z. */
	yaw: number;
}

export interface Arena
{
	name: string;
	/** Everything solid. */
	world: World;
	/** Drawn but not solid: liquids, func_illusionary. */
	decor: Brush[];
	spawns: SpawnSpot[];
	/** Where the practice dummies stand, and which character model each one uses. */
	dummies: { x: number; y: number; z: number; model: string }[];
	/**
	 * Every other point entity, by classname (a DECORATE class for our items), dropped onto the
	 * floor below it. Which of them are items is up to the game's classes (see items.ts).
	 */
	things: MapThing[];
	/** Problems that didn't stop the map loading. */
	warnings: string[];
}

export interface MapThing
{
	classname: string;
	/** Bottom center, meters. */
	x: number;
	y: number;
	z: number;
	/** Radians, three.js convention, like SpawnSpot.yaw. */
	yaw: number;
	line: number;
}

/** Materials the client draws the firing range (maps/range.map) with. */
export const RANGE_MATERIALS = { floor: "range/floor", light: "range/light", dark: "range/dark" } as const;

/** Quake's axes (z up, units) to ours (y up, meters). A rotation, so brushes keep their handedness. */
export function fromQuake(p: MapPoint): MapPoint
{
	return { x: p.x / UNITS_PER_METER, y: p.z / UNITS_PER_METER, z: -p.y / UNITS_PER_METER };
}

/** Quake's player origin sits this far above its feet (the hull's mins). */
const QUAKE_ORIGIN_HEIGHT = 24;
/** How far below a spawn spot to look for the floor. */
const SPAWN_DROP = 8;
/** How far below an item to look for the floor: Quake's droptofloor goes 256 units. */
const ITEM_DROP = 256 / UNITS_PER_METER;
/** Entities that aren't things: placed by the game itself, or Quake editor-only ones. */
const NOT_THINGS = new Set(["worldspawn", "info_player_deathmatch", "info_player_start", "info_player_coop", "info_dummy", "info_null", "info_notnull", "light"]);

/**
 * Brush entities that aren't solid. Doors, platforms and other movers are solid where the map
 * puts them (closed), until there are movers.
 */
const isTrigger = (classname: string) => classname.startsWith("trigger_");
const isDecor = (classname: string) => classname === "func_illusionary";
/** A material's own name, without its folder: "special/clip" is "clip". */
const baseName = (material: string) => material.slice(material.lastIndexOf("/") + 1).toLowerCase();
/** Liquids: ours live in textures/liquid/, Quake's names start with '*'. Drawn see-through, not solid. */
export const isLiquid = (material: string) => material.toLowerCase().startsWith("liquid/") || baseName(material).startsWith("*");
/**
 * Never drawn: everything in textures/special/ (sky, clip, trigger, skip, hint), and Quake's
 * folderless names for the same (sky*, clip, trigger, skip, hint*).
 */
export const isHidden = (material: string) => material.includes("/")
	? material.toLowerCase().startsWith("special/")
	: /^(sky|clip$|trigger$|skip$|hint)/i.test(material);
/** Whether a brush hides the faces it covers when drawing: not invisible player clip. */
export const hidesFaces = (brush: Brush) => !brush.faces.some((face) => baseName(face.material) === "clip");

/** A .map (Quake or TrenchBroom) as an arena: brushes, spawns from info_player_deathmatch, dummies from info_dummy. */
export function loadMap(text: string, name: string): Arena
{
	const parsed = parseMap(text);
	const warnings = [...parsed.warnings];
	const solid: Brush[] = [];
	const decor: Brush[] = [];
	for (const entity of parsed.entities)
	{
		const classname = entity.properties.get("classname") ?? "";
		if (isTrigger(classname))
			continue;
		for (const source of entity.brushes)
		{
			const sides: BrushSide[] = [];
			for (const side of source.sides)
			{
				const [a, b, c] = side.points.map(fromQuake) as [MapPoint, MapPoint, MapPoint];
				const plane = planeFromPoints(a, b, c);
				if (plane)
					sides.push({ plane, material: side.texture });
			}
			const brush = makeBrush(sides);
			if (!brush)
			{
				warnings.push(`line ${source.line}: a brush with no inside, skipped`);
				continue;
			}
			if (isDecor(classname) || brush.faces.some((face) => isLiquid(face.material)))
				decor.push(brush);
			else
				solid.push(brush);
		}
	}
	const world = new World(solid);

	/** Where a player-sized entity ends up: its origin, dropped onto the floor (Quake's droptofloor). */
	const standAt = (entity: MapEntity): MapPoint | null =>
	{
		const origin = (entity.properties.get("origin") ?? "0 0 0").split(/\s+/).map(Number);
		if (origin.length !== 3 || origin.some((v) => !Number.isFinite(v)))
		{
			warnings.push(`line ${entity.line}: a ${entity.properties.get("classname")} with a bad origin, skipped`);
			return null;
		}
		const at = fromQuake({ x: origin[0]!, y: origin[1]!, z: origin[2]! - QUAKE_ORIGIN_HEIGHT });
		const mins = { x: -14 / UNITS_PER_METER, y: 0, z: -14 / UNITS_PER_METER };
		const maxs = { x: 14 / UNITS_PER_METER, y: 56 / UNITS_PER_METER, z: 14 / UNITS_PER_METER };
		const drop = world.trace(at, { ...at, y: at.y - SPAWN_DROP }, mins, maxs);
		if (drop.startSolid)
			warnings.push(`line ${entity.line}: a ${entity.properties.get("classname")} inside a wall`);
		return drop.allSolid ? at : drop.end;
	};

	const all = (classname: string) => parsed.entities.filter((e) => e.properties.get("classname") === classname);
	let spots = all("info_player_deathmatch");
	if (spots.length === 0)
		spots = [...all("info_player_start"), ...all("info_player_coop")];
	const spawns: SpawnSpot[] = [];
	for (const entity of spots)
	{
		const floor = standAt(entity);
		// Quake's angle: 0 faces +x (east), 90 faces +y (north, our -z).
		const angle = Number(entity.properties.get("angle") ?? 0);
		if (floor)
			spawns.push({ x: floor.x, y: floor.y, z: floor.z, yaw: (angle - 90) * Math.PI / 180 });
	}
	if (spawns.length === 0)
	{
		warnings.push("no info_player_deathmatch or info_player_start; spawning at the origin");
		spawns.push({ x: 0, y: 0, z: 0, yaw: 0 });
	}
	const dummies: Arena["dummies"] = [];
	for (const entity of all("info_dummy"))
	{
		const floor = standAt(entity);
		if (floor)
			dummies.push({ x: floor.x, y: floor.y, z: floor.z, model: (entity.properties.get("model") ?? "a").toLowerCase() });
	}
	// Items' origins are at their bottom (the .fgd boxes start at 0), so they drop as points.
	const things: MapThing[] = [];
	for (const entity of parsed.entities)
	{
		const classname = entity.properties.get("classname") ?? "";
		if (entity.brushes.length > 0 || NOT_THINGS.has(classname) || classname.startsWith("light_"))
			continue;
		const origin = (entity.properties.get("origin") ?? "0 0 0").split(/\s+/).map(Number);
		if (origin.length !== 3 || origin.some((v) => !Number.isFinite(v)))
		{
			warnings.push(`line ${entity.line}: a ${classname} with a bad origin, skipped`);
			continue;
		}
		const at = fromQuake({ x: origin[0]!, y: origin[1]!, z: origin[2]! });
		// From a hair above, so an origin exactly on the floor finds that floor.
		const start = { ...at, y: at.y + 0.01 };
		const drop = world.trace(start, { ...at, y: at.y - ITEM_DROP }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
		const floor = drop.startSolid || drop.fraction >= 1 ? at : drop.end;
		const angle = Number(entity.properties.get("angle") ?? 0);
		things.push({ classname, x: floor.x, y: floor.y, z: floor.z, yaw: (angle - 90) * Math.PI / 180, line: entity.line });
	}
	return { name, world, decor, spawns, dummies, things, warnings };
}
