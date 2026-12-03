// Writes TrenchBroom's Actors.fgd from the game's DECORATE, MAPINFO and MODELDEF (see
// src/shared/game/fgd.ts). Run by the Vite plugin in vite.config.ts and by `npm run fgd`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseModelDef } from "../src/shared/defs/modeldef";
import { ACTORS_FGD, actorsFgd } from "../src/shared/game/fgd";
import { loadGameData } from "../src/shared/game/gamedata";

export async function makeActorsFgd(root: string): Promise<string>
{
	const gameDir = join(root, "public/game");
	const game = await loadGameData(async (path) => readFileSync(join(gameDir, path), "utf8"));
	const models = parseModelDef(readFileSync(join(gameDir, "modeldef.txt"), "utf8"), "modeldef.txt").models;
	return actorsFgd(game, models);
}

/** Rewrites Actors.fgd if it changed; returns whether it did. */
export async function writeActorsFgd(root: string): Promise<boolean>
{
	const text = await makeActorsFgd(root);
	const out = join(root, ACTORS_FGD);
	if (existsSync(out) && readFileSync(out, "utf8") === text)
		return false;
	writeFileSync(out, text);
	return true;
}
