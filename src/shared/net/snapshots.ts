// Snapshots only carry what changed since the last one sent to that player (see the "snap"
// message in protocol.ts). SnapshotReader keeps what came before and turns each one back into the
// whole picture: every player with their roster entry and latest motion. Messages arrive in order
// and none are lost (a WebSocket, or the offline loopback), so each builds on the last.
import { PlayerInfo, PlayerSnapshot, ServerMessage } from "./protocol";

export type SnapMessage = Extract<ServerMessage, { t: "snap" }>;

/** A snapshot with every player filled in. */
export type FullSnapshot = Omit<SnapMessage, "roster" | "gone" | "moves"> & { players: PlayerSnapshot[] };

export class SnapshotReader
{
	/** In the order players joined, as the server lists them. */
	private readonly roster = new Map<number, PlayerInfo>();
	private readonly motion = new Map<number, Omit<PlayerSnapshot, keyof PlayerInfo>>();

	read(message: SnapMessage): FullSnapshot
	{
		const { roster, gone, moves, ...rest } = message;
		for (const info of roster ?? [])
			this.roster.set(info.id, info);
		for (const id of gone ?? [])
		{
			this.roster.delete(id);
			this.motion.delete(id);
		}
		for (const [id, x, y, z, yaw, pitch, speed] of moves)
			this.motion.set(id, { x, y, z, yaw, pitch, speed });
		const players = [...this.roster.values()].map((info) => ({ ...info, ...(this.motion.get(info.id) ?? { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, speed: 0 }) }));
		return { ...rest, players };
	}
}
