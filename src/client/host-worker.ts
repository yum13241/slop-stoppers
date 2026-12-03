// The game server of a game hosted in this browser, in a worker of its own: browsers slow a page's
// timers down to about once a second while its tab is in the background, which would freeze the
// game for everyone whenever the host looked at another tab. Workers keep their timers.
// The page (host.ts) carries the messages: from the host's own player, and over WebRTC from everyone else.
import { loadMap } from "../shared/game/arena";
import { defaultMap, findMap, loadGameData, mapPath } from "../shared/game/gamedata";
import { GameServer } from "../shared/game/server";
import { PeerRoom } from "../shared/net/peer-room";
import { RoomRules, ServerMessage } from "../shared/net/protocol";
import { ServerEncoder, WireData } from "../shared/net/wire";
import { TICRATE } from "../shared/sim/weapons";
import { readGameFile } from "./game-files";

export type ToWorker =
	| { t: "init"; rules: RoomRules }
	| { t: "data"; peer: string; data: string }
	| { t: "close"; peer: string };

export type FromWorker =
	/** The room is running; rules.map is the map it plays. */
	| { t: "ready"; rules: RoomRules }
	| { t: "failed"; message: string }
	| { t: "send"; peer: string; data: WireData }
	| { t: "drop"; peer: string; reason: string };

const post = (message: FromWorker) =>
{
	// A binary snapshot's bytes are handed over rather than copied.
	if (message.t === "send" && typeof message.data !== "string")
		postMessage(message, { transfer: [message.data.buffer] });
	else
		postMessage(message);
};

/** One per connection, for binary snapshots (see wire.ts). */
const encoders = new Map<string, ServerEncoder>();
function encode(peer: string, message: ServerMessage): WireData
{
	let encoder = encoders.get(peer);
	if (!encoder)
		encoders.set(peer, encoder = new ServerEncoder());
	return encoder.encode(message);
}

let room: PeerRoom | null = null;
/** Messages that came in while the game files were loading. */
const waiting: ToWorker[] = [];

async function start(rules: RoomRules): Promise<void>
{
	try
	{
		const game = await loadGameData(readGameFile);
		// Only maps MAPINFO lists, as in a Cloudflare room.
		const entry = (typeof rules.map === "string" ? findMap(game, rules.map) : undefined) ?? defaultMap(game);
		const arena = loadMap(await readGameFile(mapPath(entry.lump)), entry.lump);
		const roomRules = { ...rules, map: entry.lump };
		room = new PeerRoom(
			new GameServer(game, arena, roomRules),
			(peer: string, message: ServerMessage) => post({ t: "send", peer, data: encode(peer, message) }),
			(peer: string, reason: string) =>
			{
				encoders.delete(peer);
				post({ t: "drop", peer, reason });
			},
		);
		post({ t: "ready", rules: roomRules });
		for (const message of waiting.splice(0))
			handle(message);
		// Checked twice per tic; each check runs however many tics are due.
		setInterval(() => room!.run(performance.now()), 1000 / TICRATE / 2);
	}
	catch (error)
	{
		post({ t: "failed", message: `The game couldn't start: ${(error as Error).message}` });
	}
}

function handle(message: ToWorker): void
{
	if (message.t === "init")
	{
		void start(message.rules);
		return;
	}
	if (!room)
	{
		waiting.push(message);
		return;
	}
	if (message.t === "data")
	{
		// Bring the clock up to date first, so inputs land on the tic they were meant for.
		room.run(performance.now());
		room.receive(message.peer, message.data);
	}
	else
	{
		room.close(message.peer);
		encoders.delete(message.peer);
	}
}

addEventListener("message", (event: MessageEvent<ToWorker>) => handle(event.data));
