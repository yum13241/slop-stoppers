// How the client talks to a game: a WebSocket to a room, or (offline) a GameServer running right
// here in the page. Both carry the same JSON, so the offline range exercises the real netcode,
// and ?lag= gives it a fake round trip for testing prediction.
import { Arena } from "../shared/game/arena";
import { GameData } from "../shared/game/gamedata";
import { GameServer } from "../shared/game/server";
import { ClientMessage, RoomRules, ServerMessage } from "../shared/net/protocol";
import { ServerDecoder, ServerEncoder } from "../shared/net/wire";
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

const ROOM_KEY_STORAGE = "slopstoppers.roomKey";

/**
 * Opening a Cloudflare room takes the server's ROOM_KEY (see src/server/worker.ts). `?roomkey=KEY`
 * saves it in this browser and takes it out of the address bar, so it doesn't end up in links
 * you share; `?roomkey=` with nothing forgets it.
 */
export function takeRoomKey(params: URLSearchParams): void
{
	if (!params.has("roomkey"))
		return;
	saveRoomKey(params.get("roomkey") ?? "");
	params.delete("roomkey");
	const query = params.toString();
	history.replaceState(null, "", `${location.pathname}${query ? `?${query}` : ""}`);
}

/** Saves the room key in this browser, or forgets it (an empty key). */
export function saveRoomKey(key: string): void
{
	try
	{
		if (key)
			localStorage.setItem(ROOM_KEY_STORAGE, key);
		else
			localStorage.removeItem(ROOM_KEY_STORAGE);
	}
	catch
	{
		// Storage blocked: nothing to save it in.
	}
}

export function savedRoomKey(): string | null
{
	try
	{
		return localStorage.getItem(ROOM_KEY_STORAGE);
	}
	catch
	{
		return null;
	}
}

/** A connection that can be refused or lost before the game takes it over: closedReason says why. */
export interface JoinableConnection extends Connection
{
	closedReason: string | null;
}

export class SocketConnection implements JoinableConnection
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
		const key = savedRoomKey();
		this.socket = new WebSocket(`${scheme}://${location.host}/room/${encodeURIComponent(room)}${key ? `?key=${encodeURIComponent(key)}` : ""}`);
		let opened = false;
		this.socket.addEventListener("open", () =>
		{
			opened = true;
			for (const data of this.queue.splice(0))
				this.socket.send(data);
		});
		this.socket.binaryType = "arraybuffer";
		const decoder = new ServerDecoder();
		this.socket.addEventListener("message", (e) => this.onMessage(decoder.decode(e.data as string | ArrayBuffer)));
		this.socket.addEventListener("close", (e) =>
		{
			// Never connected: nothing answers at /room. Under `npm run dev`, Vite passes it on to a
			// local Worker, which has to be started separately.
			const unreachable = import.meta.env.DEV
				? "Couldn't reach the room server. With npm run dev, rooms also need `npx wrangler dev` running (see the README)."
				: "Couldn't reach the room server.";
			this.closedReason ??= e.reason || (opened ? `connection closed (${e.code})` : unreachable);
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
	connection: JoinableConnection;
	/** Null if the room refused or the connection closed first; connection.closedReason says why. */
	welcome: Extract<ServerMessage, { t: "welcome" }> | null;
	/**
	 * Everything after the welcome, until the caller takes over the connection (it keeps filling
	 * until then). Snapshots only carry what changed, so none can be skipped.
	 */
	held: ServerMessage[];
}

/**
 * Says hello to a room and waits for its welcome, which carries the room's rules (its map among
 * them). Messages after it are held for the caller (see RoomJoin.held).
 */
export function joinRoom(connection: JoinableConnection, hello: Extract<ClientMessage, { t: "hello" }>): Promise<RoomJoin>
{
	return new Promise((resolve) =>
	{
		const held: ServerMessage[] = [];
		connection.onMessage = (message) =>
		{
			if (message.t === "welcome")
			{
				resolve({ connection, welcome: message, held });
				connection.onMessage = (later) => held.push(later);
			}
			else if (message.t === "error")
				connection.closedReason = message.message;
		};
		connection.onClose = () => resolve({ connection, welcome: null, held });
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

	/** Encoded and decoded exactly as over a real connection, so anything that doesn't survive it shows up offline too. */
	private readonly encoder = new ServerEncoder();
	private readonly decoder = new ServerDecoder();

	private deliver(message: ServerMessage): void
	{
		const data = this.encoder.encode(message);
		this.later(() => this.onMessage(this.decoder.decode(data)));
	}

	private later(fn: () => void): void
	{
		if (this.lag > 0)
			setTimeout(fn, this.lag / 2);
		else
			queueMicrotask(fn);
	}
}
