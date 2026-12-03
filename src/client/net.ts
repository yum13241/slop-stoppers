// How the client talks to a game: a WebSocket to a room, or (offline) a GameServer running right
// here in the page. Both carry the same JSON, so the offline range exercises the real netcode,
// and ?lag= gives it a fake round trip for testing prediction.
import { Arena } from "../shared/game/arena";
import { GameData } from "../shared/game/gamedata";
import { GameServer } from "../shared/game/server";
import { ClientMessage, RoomRules, ServerMessage } from "../shared/net/protocol";
import { TICRATE } from "../shared/sim/weapons";

export interface Connection
{
	/** "offline" or the room code, for the HUD. */
	readonly label: string;
	send(message: ClientMessage): void;
	onMessage: (message: ServerMessage) => void;
	onClose: (reason: string) => void;
	close(): void;
}

export class SocketConnection implements Connection
{
	readonly label: string;
	onMessage: (message: ServerMessage) => void = () => {};
	onClose: (reason: string) => void = () => {};
	/** Why it closed, once it has. */
	closedReason: string | null = null;
	private readonly socket: WebSocket;
	private readonly queue: string[] = [];

	constructor(room: string)
	{
		this.label = `room ${room.toUpperCase()}`;
		const scheme = location.protocol === "https:" ? "wss" : "ws";
		this.socket = new WebSocket(`${scheme}://${location.host}/room/${encodeURIComponent(room)}`);
		this.socket.addEventListener("open", () =>
		{
			for (const data of this.queue.splice(0))
				this.socket.send(data);
		});
		this.socket.addEventListener("message", (e) => this.onMessage(JSON.parse(String(e.data))));
		this.socket.addEventListener("close", (e) =>
		{
			this.closedReason ??= e.reason || `connection closed (${e.code})`;
			this.onClose(this.closedReason);
		});
	}

	send(message: ClientMessage): void
	{
		const data = JSON.stringify(message);
		if (this.socket.readyState === WebSocket.OPEN)
			this.socket.send(data);
		else if (this.socket.readyState === WebSocket.CONNECTING)
			this.queue.push(data);
	}

	close(): void
	{
		this.socket.close();
	}
}

export interface RoomJoin
{
	connection: SocketConnection;
	/** Null if the room refused or the connection closed first; connection.closedReason says why. */
	welcome: Extract<ServerMessage, { t: "welcome" }> | null;
}

/**
 * Says hello to a room and waits for its welcome, which carries the room's rules (its map among
 * them). Snapshots that arrive before the caller takes over the connection are dropped: the next
 * one is never more than a couple of tics away.
 */
export function joinRoom(room: string, hello: Extract<ClientMessage, { t: "hello" }>): Promise<RoomJoin>
{
	return new Promise((resolve) =>
	{
		const connection = new SocketConnection(room);
		connection.onMessage = (message) =>
		{
			if (message.t === "welcome")
				resolve({ connection, welcome: message });
			else if (message.t === "error")
				connection.closedReason = message.message;
		};
		connection.onClose = () => resolve({ connection, welcome: null });
		connection.send(hello);
	});
}

export class LoopbackConnection implements Connection
{
	readonly label: string;
	onMessage: (message: ServerMessage) => void = () => {};
	onClose: (reason: string) => void = () => {};
	readonly server: GameServer;
	private readonly timer: ReturnType<typeof setInterval>;
	private id: number | null = null;
	private nextTic = performance.now();

	/** lag: fake round trip in milliseconds, half each way. */
	constructor(game: GameData, arena: Arena, rules: RoomRules, private readonly lag: number)
	{
		this.label = lag > 0 ? `offline, ${lag} ms fake lag` : "offline";
		this.server = new GameServer(game, arena, rules);
		this.timer = setInterval(() => this.run(), 1000 / TICRATE / 2);
	}

	send(message: ClientMessage): void
	{
		// Through JSON both ways, exactly like the socket, so anything that doesn't survive it shows up here too.
		const data = JSON.stringify(message);
		this.later(() =>
		{
			const parsed = JSON.parse(data) as ClientMessage;
			if (parsed.t === "hello")
			{
				const joined = this.server.join(parsed.name, parsed.primary ?? null);
				this.id = joined.id;
				this.deliver(joined.welcome);
				return;
			}
			if (this.id !== null)
			{
				// A real room keeps its own time; here the server shares the page's thread, so after
				// a stall it catches its clock up before taking the inputs that piled up meanwhile.
				this.run();
				for (const reply of this.server.receive(this.id, parsed))
					this.deliver(reply);
			}
		});
	}

	close(): void
	{
		clearInterval(this.timer);
	}

	private run(): void
	{
		const now = performance.now();
		if (now - this.nextTic > 250)
			this.nextTic = now;
		while (now >= this.nextTic)
		{
			this.nextTic += 1000 / TICRATE;
			this.server.step();
			if (this.server.snapshotDue && this.id !== null)
			{
				const snapshot = this.server.snapshotFor(this.id);
				if (snapshot)
					this.deliver(snapshot);
			}
		}
	}

	private deliver(message: ServerMessage): void
	{
		const data = JSON.stringify(message);
		this.later(() => this.onMessage(JSON.parse(data)));
	}

	private later(fn: () => void): void
	{
		if (this.lag > 0)
			setTimeout(fn, this.lag / 2);
		else
			queueMicrotask(fn);
	}
}
