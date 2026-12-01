// A map as the game uses it: solid brushes (the server collides and traces against them, the
// client draws them), plus spawn spots. The firing range is built here from boxes; real maps come
// from .map files (loadMap).
import { UNITS_PER_METER } from "../sim/movement";
import { Brush, BrushSide, boxBrush, makeBrush, planeFromPoints } from "../world/brush";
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
	/** Problems that didn't stop the map loading. */
	warnings: string[];
}

/** Materials the client draws the range with. */
export const RANGE_MATERIALS = { floor: "range/floor", light: "range/light", dark: "range/dark" } as const;

function rangeBrushes(): Brush[]
{
	const brushes: Brush[] = [
		// The floor, under the whole arena.
		boxBrush({ min: { x: -200, y: -1, z: -200 }, max: { x: 200, y: 0, z: 200 } }, RANGE_MATERIALS.floor),
	];
	/** Meters: center on the ground, then width (x), height, depth (z). */
	const add = (x: number, z: number, w: number, h: number, d: number, dark = false) =>
		brushes.push(boxBrush({ min: { x: x - w / 2, y: 0, z: z - d / 2 }, max: { x: x + w / 2, y: h, z: z + d / 2 } }, dark ? RANGE_MATERIALS.dark : RANGE_MATERIALS.light));
	// Distance markers and some cover.
	for (const z of [-5, -15, -30, -50])
	{
		add(-6, z, 1, 0.5, 1, true);
		add(6, z, 1, 0.5, 1, true);
	}
	add(-9, -10, 2, 2, 2);
	add(10, -22, 4, 1.2, 1);
	add(-12, -40, 6, 3, 1);
	add(0, -70, 40, 6, 2);
	// Movement test bits: stairs (0.25 m steps, under the 18-unit step height), a platform you can
	// jump onto (Quake's jump clears about 1.4 m), and one you can't (2 m).
	for (let i = 1; i <= 4; i++)
		add(13, 4 - i * 1.2, 3, 0.25 * i, 1.2, true);
	add(13, -3.5, 3, 1.0, 2.4);
	add(16.5, 2, 2, 1.2, 2);
	add(16.5, -1, 2, 2, 2);
	add(-20, -30, 1, 6, 80);
	add(20, -30, 1, 6, 80);
	// Walls closing off the ends, so nobody walks out of the map.
	add(0, 11, 41, 6, 1);
	return brushes;
}

export function rangeArena(): Arena
{
	const spawn = (x: number, z: number, yaw: number): SpawnSpot => ({ x, y: 0, z, yaw });
	const dummy = (x: number, z: number, model: string) => ({ x, y: 0, z, model });
	return {
		name: "range",
		world: new World(rangeBrushes()),
		decor: [],
		spawns: [
			spawn(0, 8, 0),
			spawn(-10, 6, 0),
			spawn(10, 6, 0),
			spawn(-16, -20, -Math.PI / 2),
			spawn(16, -45, Math.PI / 2),
			spawn(-16, -60, -Math.PI / 2),
			spawn(8, -62, Math.PI),
			spawn(-4, -25, Math.PI),
		],
		dummies: [
			dummy(-2, -5, "a"), dummy(2, -5, "k"), dummy(-3, -15, "c"), dummy(3, -15, "r"),
			dummy(0, -30, "g"), dummy(-4, -50, "m"), dummy(4, -50, "h"),
		],
		warnings: [],
	};
}

/** Quake's axes (z up, units) to ours (y up, meters). A rotation, so brushes keep their handedness. */
export function fromQuake(p: MapPoint): MapPoint
{
	return { x: p.x / UNITS_PER_METER, y: p.z / UNITS_PER_METER, z: -p.y / UNITS_PER_METER };
}

/** Quake's player origin sits this far above its feet (the hull's mins). */
const QUAKE_ORIGIN_HEIGHT = 24;
/** How far below a spawn spot to look for the floor. */
const SPAWN_DROP = 8;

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
	return { name, world, decor, spawns, dummies, warnings };
}
