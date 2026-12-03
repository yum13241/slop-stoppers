import { GameServer } from "../src/shared/game/server";

/**
 * Joins a player and spawns them at once, as if their first input pressed fire, so a test's own
 * inputs can start at 0. (Joining on its own leaves you waiting to spawn; see server.ts.)
 */
export function joinSpawned(server: GameServer, name: string, primary: string | null = null): number
{
	const { id } = server.join(name, primary);
	const internals = server as unknown as { players: Map<number, unknown>; respawn(player: unknown): void };
	internals.respawn(internals.players.get(id));
	return id;
}
