import * as THREE from "three";
import { ModelDef, parseModelDef } from "../shared/defs/modeldef";
import { parseSndInfo, SoundInfo } from "../shared/defs/sndinfo";
import { GameData, loadGameData } from "../shared/game/gamedata";
import { GAME_ROOT, readGameFile } from "./game-files";

/** Everything the room loads, plus what only the page needs: models and sounds. */
export interface GameDefs extends GameData
{
	models: ModelDef[];
	palette: Map<string, number>;
	sounds: SoundInfo;
}

export { readGameFile };

export async function loadGameDefs(): Promise<GameDefs>
{
	const game = await loadGameData(readGameFile);
	const warnings = [...game.warnings];
	const modelFile = parseModelDef(await readGameFile("modeldef.txt"), "modeldef.txt");
	const sounds = parseSndInfo(await readGameFile("sndinfo.txt"), "sndinfo.txt");
	warnings.push(...sounds.warnings);
	for (const warning of warnings)
		console.warn(warning);
	return { ...game, warnings, models: modelFile.models, palette: modelFile.materials, sounds };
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
