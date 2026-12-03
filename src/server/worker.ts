// Static files are served by Workers Static Assets; this only handles /room/<code> and
// /signal/<code>. Rooms are private: whoever has the code can join. A room is one Durable Object
// running one GameServer (src/shared/game/server.ts) at 35 tics a second while anyone is connected.
// A signal is one Durable Object that introduces players to a game hosted in someone's browser
// (see src/shared/net/signal.ts); the game itself never goes through it.
import { DurableObject } from "cloudflare:workers";
import { loadMap } from "../shared/game/arena";
import { defaultMap, findMap, loadGameData, mapPath } from "../shared/game/gamedata";
import { GameServer } from "../shared/game/server";
import { ClientMessage, RoomRules, ServerMessage } from "../shared/net/protocol";
import { HostSignal, JoinerSignal, KEEPALIVE, KEEPALIVE_REPLY, ROOM_CODE, ToHost, ToJoiner } from "../shared/net/signal";
import { ServerEncoder } from "../shared/net/wire";
import { TICRATE } from "../shared/sim/weapons";

interface Env
{
	ROOMS: DurableObjectNamespace<Room>;
	SIGNALS: DurableObjectNamespace<Signal>;
	/**
	 * Opening a Cloudflare room (the first player in) needs this, as ?key= on the socket's URL, so
	 * nobody else can run games on the account's quota. Set it with `npx wrangler secret put
	 * ROOM_KEY`. Unset, nobody can open a room, except on a local `wrangler dev`.
	 */
	ROOM_KEY?: string;
	ASSETS: Fetcher;
}

/** Signaling messages are SDP offers, answers and ICE candidates: a few kilobytes at most. */
const MAX_SIGNAL_BYTES = 32 * 1024;
/** One player connecting needs a few dozen messages; more is someone using it as a relay. */
const MAX_JOINER_MESSAGES = 100;
/** Players in the middle of connecting to one hosted game at once. */
const MAX_JOINING = 16;

/** Whether this request may open a room: the right ROOM_KEY, or a local `wrangler dev`. */
async function mayOpenRoom(url: URL, env: Env): Promise<boolean>
{
	if (url.hostname === "localhost" || url.hostname === "127.0.0.1")
		return true;
	const given = url.searchParams.get("key");
	if (!env.ROOM_KEY || !given)
		return false;
	// Hashed first so both sides are the same length, as timingSafeEqual needs.
	const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
	return crypto.subtle.timingSafeEqual(await digest(given), await digest(env.ROOM_KEY));
}

// Most players are in the Western Hemisphere; eastern North America is the fairest middle.
const ROOM_LOCATION: DurableObjectLocationHint = "enam";
const TIC_MS = 1000 / TICRATE;

export default {
	async fetch(request, env): Promise<Response>
	{
		const [, kind, code] = new URL(request.url).pathname.match(/^\/(room|signal)\/([^/]+)$/) ?? [];
		if (!kind || !code || !ROOM_CODE.test(code))
			return new Response("Not found", { status: 404 });
		if (request.headers.get("Upgrade") !== "websocket")
			return new Response("Expected a WebSocket", { status: 426 });

		if (kind === "signal")
			return env.SIGNALS.get(env.SIGNALS.idFromName(code.toUpperCase())).fetch(request);
		const id = env.ROOMS.idFromName(code.toUpperCase());
		return env.ROOMS.get(id, { locationHint: ROOM_LOCATION }).fetch(request);
	},
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env>
{
	private game: Promise<GameServer> | null = null;
	/** One per player's connection, for binary snapshots (see wire.ts). They go with the game. */
	private readonly encoders = new Map<number, ServerEncoder>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private nextTic = 0;

	override async fetch(request: Request): Promise<Response>
	{
		const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
		// Hibernation API, but a running game never hibernates: its timer keeps the object awake.
		// Once everyone has left, the timer stops and an empty room costs nothing.
		this.ctx.acceptWebSocket(server);
		server.serializeAttachment({ opener: await mayOpenRoom(new URL(request.url), this.env) });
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

		const attachment = socket.deserializeAttachment() as { id?: number; opener?: boolean } | null;
		const id = attachment?.id;
		if (message.t === "hello")
		{
			if (id !== undefined)
				return;
			if (!this.game && attachment?.opener !== true)
			{
				send(socket, { t: "error", message: "This room isn't open. Only the server's owner can open rooms; anyone can host a game in their browser with ?host." });
				socket.close(4005, "room not open");
				return;
			}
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
			send(socket, reply, this.encoderFor(id));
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
		this.encoders.delete(id);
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

	private encoderFor(id: number): ServerEncoder
	{
		let encoder = this.encoders.get(id);
		if (!encoder)
			this.encoders.set(id, encoder = new ServerEncoder());
		return encoder;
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
					send(socket, snapshot, this.encoderFor(id!));
			}
		}
	}
}

/** For messages before a player has joined, which are never snapshots. */
const NO_PLAYER = new ServerEncoder();

function send(socket: WebSocket, message: ServerMessage, encoder = NO_PLAYER): void
{
	try
	{
		socket.send(encoder.encode(message));
	}
	catch
	{
		// Closing; webSocketClose cleans up.
	}
}

/**
 * Introduces players to a game hosted in someone's browser. The host keeps a socket here
 * (?role=host) for as long as the game runs; each joining player (?role=join) opens one, trades a
 * WebRTC offer, answer and ICE candidates with the host through it, and closes it once connected.
 * Sockets are tagged rather than kept in memory, so the object can hibernate between messages and
 * costs next to nothing while nobody is joining.
 */
export class Signal extends DurableObject<Env>
{
	constructor(ctx: DurableObjectState, env: Env)
	{
		super(ctx, env);
		// Keepalives are answered without waking the object.
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(KEEPALIVE, KEEPALIVE_REPLY));
	}

	override async fetch(request: Request): Promise<Response>
	{
		const role = new URL(request.url).searchParams.get("role");
		const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
		const refuse = (message: string) =>
		{
			this.ctx.acceptWebSocket(server, ["refused"]);
			sendSignal(server, { t: "error", message });
			server.close(4003, message.slice(0, 120));
			return new Response(null, { status: 101, webSocket: client });
		};
		const host = this.ctx.getWebSockets("host")[0];
		if (role !== "host" && this.ctx.getWebSockets("join").length >= MAX_JOINING)
			return refuse("Too many players are joining this game at once. Try again in a moment.");
		if (role === "host")
		{
			if (host)
				return refuse("Someone is already hosting a game with that code.");
			this.ctx.acceptWebSocket(server, ["host"]);
			sendSignal(server, { t: "hosting" });
		}
		else
		{
			if (!host)
				return refuse("Nobody is hosting a game with that code right now.");
			const peer = crypto.randomUUID().slice(0, 8);
			this.ctx.acceptWebSocket(server, ["join", `peer:${peer}`]);
			server.serializeAttachment({ peer, messages: 0 });
		}
		return new Response(null, { status: 101, webSocket: client });
	}

	override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void>
	{
		if ((typeof data === "string" ? data.length : data.byteLength) > MAX_SIGNAL_BYTES)
			return;
		let message: HostSignal | JoinerSignal;
		try
		{
			message = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
		}
		catch
		{
			return;
		}
		if (this.ctx.getTags(socket).includes("host"))
		{
			if ((message.t !== "answer" && message.t !== "ice") || !("to" in message) || typeof message.to !== "string")
				return;
			const joiner = this.ctx.getWebSockets(`peer:${message.to}`)[0];
			if (!joiner)
				return;
			sendSignal(joiner, message.t === "answer" ? { t: "answer", sdp: String(message.sdp) } : { t: "ice", candidate: message.candidate });
			return;
		}
		const peer = this.peerOf(socket);
		const host = this.ctx.getWebSockets("host")[0];
		if (!peer || !host)
			return;
		const messages = ((socket.deserializeAttachment() as { messages?: number } | null)?.messages ?? 0) + 1;
		if (messages > MAX_JOINER_MESSAGES)
		{
			socket.close(4006, "too many messages");
			return;
		}
		socket.serializeAttachment({ peer, messages });
		if (message.t === "offer")
			sendSignal(host, { t: "offer", from: peer, sdp: String(message.sdp) });
		else if (message.t === "ice")
			sendSignal(host, { t: "ice", from: peer, candidate: message.candidate });
	}

	override async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void>
	{
		this.closed(socket);
		socket.close(code, reason);
	}

	override async webSocketError(socket: WebSocket): Promise<void>
	{
		this.closed(socket);
	}

	private closed(socket: WebSocket): void
	{
		const tags = this.ctx.getTags(socket);
		if (tags.includes("host"))
		{
			// Players still connecting can't any more.
			for (const joiner of this.ctx.getWebSockets("join"))
			{
				sendSignal(joiner, { t: "error", message: "The host stopped hosting." });
				joiner.close(4004, "host left");
			}
			return;
		}
		const peer = this.peerOf(socket);
		const host = this.ctx.getWebSockets("host")[0];
		if (peer && host)
			sendSignal(host, { t: "left", from: peer });
	}

	private peerOf(socket: WebSocket): string | null
	{
		return (socket.deserializeAttachment() as { peer?: string } | null)?.peer ?? null;
	}
}

function sendSignal(socket: WebSocket, message: ToHost | ToJoiner): void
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
