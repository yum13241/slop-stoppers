import * as THREE from "three";
import { ClassInfo, compileClasses, loadDecorate } from "../shared/defs/compile";
import { ModelDef, parseModelDef } from "../shared/defs/modeldef";
import { parseSndInfo, SoundInfo } from "../shared/defs/sndinfo";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../shared/sim/weapons";

export interface GameDefs
{
	classes: Map<string, ClassInfo>;
	warnings: string[];
	models: ModelDef[];
	palette: Map<string, number>;
	sounds: SoundInfo;
}

const GAME_ROOT = "/game/";

async function readGameFile(path: string): Promise<string>
{
	// Bust the cache so edited weapon files show up on reload while balancing.
	const response = await fetch(`${GAME_ROOT}${path}?t=${Date.now()}`);
	if (!response.ok)
		throw new Error(`can't load ${path} (${response.status})`);
	return response.text();
}

export async function loadGameDefs(): Promise<GameDefs>
{
	const defs = await loadDecorate("decorate.txt", readGameFile);
	const { classes, warnings } = compileClasses(defs, { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS });
	const modelFile = parseModelDef(await readGameFile("modeldef.txt"), "modeldef.txt");
	const sounds = parseSndInfo(await readGameFile("sndinfo.txt"), "sndinfo.txt");
	warnings.push(...sounds.warnings);
	for (const warning of warnings)
		console.warn(warning);
	return { classes, warnings, models: modelFile.models, palette: modelFile.materials, sounds };
}

/** The global palette with a Model block's own Material lines on top. */
export function materialOverrides(defs: GameDefs, model?: ModelDef): Map<string, THREE.Color>
{
	const colors = new Map<string, THREE.Color>();
	for (const [name, hex] of defs.palette)
		colors.set(name, new THREE.Color(hex));
	for (const [name, hex] of model?.materials ?? [])
		colors.set(name, new THREE.Color(hex));
	return colors;
}

/** Any other file under the game folder, by its path relative to it (MuzzleFlash images, say). */
export function gameUrl(path: string): string
{
	return `${GAME_ROOT}${path}`;
}

export function modelUrl(model: ModelDef, index: number): string
{
	return `${GAME_ROOT}${model.path ? model.path + "/" : ""}${model.models.get(index)}`;
}
