// Static files are served by Workers Static Assets; this only handles /room/<code>.
// Rooms are private: whoever has the code can join. A room is one Durable Object running one
// GameServer (src/shared/game/server.ts) at 35 tics a second while anyone is connected.
import { DurableObject } from "cloudflare:workers";
import { loadMap } from "../shared/game/arena";
import { defaultMap, findMap, loadGameData, mapPath } from "../shared/game/gamedata";
import { GameServer } from "../shared/game/server";
import { ClientMessage, RoomRules, ServerMessage } from "../shared/net/protocol";
import { TICRATE } from "../shared/sim/weapons";

interface Env
{
	ROOMS: DurableObjectNamespace<Room>;
	ASSETS: Fetcher;
}

// Most players are in the Western Hemisphere; eastern North America is the fairest middle.
const ROOM_LOCATION: DurableObjectLocationHint = "enam";
const TIC_MS = 1000 / TICRATE;

export default {
	async fetch(request, env): Promise<Response>
	{
		const match = new URL(request.url).pathname.match(/^\/room\/([A-Za-z0-9]{4,12})$/);
		if (!match)
			return new Response("Not found", { status: 404 });
		if (request.headers.get("Upgrade") !== "websocket")
			return new Response("Expected a WebSocket", { status: 426 });

		const id = env.ROOMS.idFromName(match[1]!.toUpperCase());
		return env.ROOMS.get(id, { locationHint: ROOM_LOCATION }).fetch(request);
	},
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env>
{
	private game: Promise<GameServer> | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private nextTic = 0;

	override async fetch(_request: Request): Promise<Response>
	{
		const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
		// Hibernation API, but a running game never hibernates: its timer keeps the object awake.
		// Once everyone has left, the timer stops and an empty room costs nothing.
		this.ctx.acceptWebSocket(server);
		return new Response(null, { status: 101, webSocket: client });
	}

	override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void>
	{
		let message: ClientMessage;
		try
		{
			message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
		}
		catch
		{
			return;
		}

		const id = (socket.deserializeAttachment() as { id?: number } | null)?.id;
		if (message.t === "hello")
		{
			if (id !== undefined)
				return;
			// Whoever opens the room picks its rules.
			let game: GameServer;
			try
			{
				game = await (this.game ??= this.createGame(message.rules));
			}
			catch (error)
			{
				// A broken game file or map: say what, and let the next try start over.
				this.game = null;
				send(socket, { t: "error", message: `The room couldn't start: ${(error as Error).message}` });
				socket.close(4001, "room failed to start");
				return;
			}
			const joined = game.join(String(message.name ?? ""), typeof message.primary === "string" ? message.primary : null);
			socket.serializeAttachment({ id: joined.id });
			send(socket, joined.welcome);
			this.startTicking();
			return;
		}
		// A message from before the object was evicted: the game it belonged to is gone.
		if (id === undefined || !this.game)
		{
			send(socket, { t: "error", message: "The room restarted. Reload to rejoin." });
			socket.close(4000, "room restarted");
			return;
		}
		for (const reply of (await this.game).receive(id, message))
			send(socket, reply);
	}

	override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void>
	{
		await this.disconnect(socket);
		socket.close(code, reason);
	}

	override async webSocketError(socket: WebSocket): Promise<void>
	{
		await this.disconnect(socket);
	}

	private async disconnect(socket: WebSocket): Promise<void>
	{
		const id = (socket.deserializeAttachment() as { id?: number } | null)?.id;
		if (id === undefined || !this.game)
			return;
		const game = await this.game;
		game.leave(id);
		if (game.playerCount === 0)
		{
			// Nobody left: stop, and let the next visitor start fresh (with fresh weapon files).
			if (this.timer !== null)
				clearInterval(this.timer);
			this.timer = null;
			this.game = null;
		}
	}

	private async createGame(rules: RoomRules): Promise<GameServer>
	{
		// The same files the clients load, from this deployment's static assets.
		const read = async (path: string) =>
		{
			const response = await this.env.ASSETS.fetch(`https://assets.invalid/game/${path}`);
			if (!response.ok)
				throw new Error(`can't load ${path} (${response.status})`);
			return response.text();
		};
		const game = await loadGameData(read);
		// Only maps MAPINFO lists. Anything else (or none) plays the first one listed, and the welcome
		// says so: its rules carry the map the room really plays.
		const entry = (typeof rules?.map === "string" ? findMap(game, rules.map) : undefined) ?? defaultMap(game);
		const arena = loadMap(await read(mapPath(entry.lump)), entry.lump);
		return new GameServer(game, arena, {
			selectEmpty: rules?.selectEmpty === true, autoSwitch: rules?.autoSwitch === true, dummies: rules?.dummies === true, suicide: rules?.suicide === true,
			inputBatch: rules?.inputBatch === 1 ? 1 : 2, map: entry.lump,
		});
	}

	private startTicking(): void
	{
		if (this.timer !== null)
			return;
		this.nextTic = Date.now();
		// Checked twice per tic; each check runs however many tics are due, so the game keeps 35 Hz
		// on average even when a timer fires late.
		this.timer = setInterval(() => void this.run(), TIC_MS / 2);
	}

	private async run(): Promise<void>
	{
		if (!this.game)
			return;
		const game = await this.game;
		const now = Date.now();
		// Asleep for a long while (a stall): skip ahead instead of running a burst of tics.
		if (now - this.nextTic > 250)
			this.nextTic = now;
		while (now >= this.nextTic)
		{
			this.nextTic += TIC_MS;
			game.step();
			if (!game.snapshotDue)
				continue;
			for (const socket of this.ctx.getWebSockets())
			{
				const id = (socket.deserializeAttachment() as { id?: number } | null)?.id;
				const snapshot = id === undefined ? null : game.snapshotFor(id);
				if (snapshot)
					send(socket, snapshot);
			}
		}
	}
}

function send(socket: WebSocket, message: ServerMessage): void
{
	try
	{
		socket.send(JSON.stringify(message));
	}
	catch
	{
		// Closing; webSocketClose cleans up.
	}
}
