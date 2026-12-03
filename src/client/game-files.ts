// Reading the game's files (public/game) from the page or a worker. Kept apart from defs-loader,
// which brings in three.js, so the host's game server worker stays small.

export const GAME_ROOT = "/game/";

export async function readGameFile(path: string): Promise<string>
{
	// Bust the cache so edited weapon files show up on reload while balancing.
	const response = await fetch(`${GAME_ROOT}${path}?t=${Date.now()}`);
	if (!response.ok)
		throw new Error(`can't load ${path} (${response.status})`);
	return response.text();
}
