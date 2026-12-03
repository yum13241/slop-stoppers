// A room run by one of its players (browser hosting): the same GameServer a Cloudflare room runs,
// with whatever carries the messages left to the caller. Each connection is a "peer" named by a
// string; the host's own player is one of them. Messages are JSON text, as in a Cloudflare room.
import { GameServer } from "../game/server";
import { TICRATE } from "../sim/weapons";
import { ClientMessage, ServerMessage } from "./protocol";

const TIC_MS = 1000 / TICRATE;
/** Bigger rooms than this send more than most home connections can upload. */
export const MAX_PEERS = 24;

export class PeerRoom
{
	/** Peer name to player id, once they've said hello. */
	private readonly players = new Map<string, number>();
	private nextTic: number | null = null;

	/**
	 * send: one message to one peer. drop: disconnect a peer, with a reason they're told first.
	 */
	constructor(
		readonly server: GameServer,
		private readonly send: (peer: string, message: ServerMessage) => void,
		private readonly drop: (peer: string, reason: string) => void,
	)
	{
	}

	get peerCount(): number
	{
		return this.players.size;
	}

	receive(peer: string, data: string): void
	{
		let message: ClientMessage;
		try
		{
			message = JSON.parse(data) as ClientMessage;
		}
		catch
		{
			return;
		}
		const id = this.players.get(peer);
		if (message?.t === "hello")
		{
			if (id !== undefined)
				return;
			if (this.players.size >= MAX_PEERS)
			{
				this.send(peer, { t: "error", message: `The game is full (${MAX_PEERS} players).` });
				this.drop(peer, "game full");
				return;
			}
			// The host picked the rules when it started the room; a joiner's are ignored, as in any room.
			const joined = this.server.join(String(message.name ?? ""), typeof message.primary === "string" ? message.primary : null);
			this.players.set(peer, joined.id);
			this.send(peer, joined.welcome);
			return;
		}
		if (id === undefined)
			return;
		for (const reply of this.server.receive(id, message))
			this.send(peer, reply);
	}

	/** The peer's connection closed. */
	close(peer: string): void
	{
		const id = this.players.get(peer);
		if (id === undefined)
			return;
		this.players.delete(peer);
		this.server.leave(id);
	}

	/**
	 * Runs every tic due by `now` (milliseconds) and sends their snapshots. Call it at least once a
	 * tic; a long stall skips ahead instead of running a burst.
	 */
	run(now: number): void
	{
		if (this.nextTic === null || now - this.nextTic > 250)
			this.nextTic = now;
		while (now >= this.nextTic)
		{
			this.nextTic += TIC_MS;
			this.server.step();
			if (!this.server.snapshotDue)
				continue;
			for (const [peer, id] of this.players)
			{
				const snapshot = this.server.snapshotFor(id);
				if (snapshot)
					this.send(peer, snapshot);
			}
		}
	}
}
