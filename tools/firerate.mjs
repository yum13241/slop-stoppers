// npm run firerate: how fast every gun players can have shoots, held and tapped, and how long it
// takes to kill, measured by running its states from the game files (see
// src/shared/game/firerate.ts).
//
//   npm run firerate                        distances 0, 10, 30 and 60 m; the player class's health
//   npm run firerate -- 5 20 50             other distances, in meters
//   npm run firerate -- --health 150 --armor 100 --save 33.335
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runnerImport } from "vite";

const args = process.argv.slice(2);
const option = (name) =>
{
	const at = args.indexOf(name);
	if (at < 0)
		return undefined;
	const value = Number(args[at + 1]);
	if (!Number.isFinite(value))
	{
		console.error(`${name} needs a number after it`);
		process.exit(1);
	}
	args.splice(at, 2);
	return value;
};
const health = option("--health");
const armor = option("--armor") ?? 0;
const savePercent = option("--save") ?? (armor > 0 ? 33.335 : 0);
const distances = args.length > 0 ? args.map(Number) : [0, 10, 30, 60];
if (distances.some((d) => !Number.isFinite(d) || d < 0))
{
	console.error("distances are meters, 0 or more: npm run firerate -- 0 10 30");
	process.exit(1);
}

const options = { configFile: false, logLevel: "error" };
const { module: data } = await runnerImport("./src/shared/game/gamedata.ts", options);
const { module: firerate } = await runnerImport("./src/shared/game/firerate.ts", options);
const gameDir = join(process.cwd(), "public/game");
const game = await data.loadGameData(async (path) => readFileSync(join(gameDir, path), "utf8"));
const player = game.playerClasses[0];
const target = { health: health ?? Number(player?.properties.get("player.maxhealth")?.[0] ?? 100), armor, savePercent };
const reports = firerate.playerWeapons(game).map((info) => firerate.measureGun(game, info, distances, target));
console.log(firerate.formatReport(reports, distances, target));
for (const warning of game.warnings)
	console.log(`warning: ${warning}`);
