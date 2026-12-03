// What the hosting check (?hostcheck) works out, apart from talking to the STUN servers:
//  - Whether this computer's router keeps the same public port for every destination
//    ("endpoint-independent mapping"). Then players can usually reach a host directly with WebRTC;
//    with a different port per destination (a "symmetric" NAT) they usually can't.
//  - How much upload a host needs: measured by running a room full of players who move and
//    shoot, and adding up what the server sends each of them.
import type { Arena } from "../game/arena";
import type { GameData } from "../game/gamedata";
import { PlayerSim, predictionHash, sanitizeInput } from "../game/player";
import { GameServer } from "../game/server";
import { TICRATE } from "../sim/weapons";
import type { NetInput, ServerMessage } from "./protocol";
import { ServerEncoder } from "./wire";

export interface Candidate
{
	/** "host", "srflx" (as a STUN server saw it), "prflx" or "relay". */
	type: string;
	address: string;
	port: number;
}

export type NatVerdict =
	/** No STUN server answered: UDP is blocked, or there's no connection. */
	| "blocked"
	/** Only one STUN server answered, so the mapping couldn't be compared. */
	| "unknown"
	/** The same public port for every destination: players can usually connect. */
	| "easy"
	/** A different public port per destination: most players can't connect directly. */
	| "symmetric";

export interface NatReport
{
	verdict: NatVerdict;
	/** The public IPv4 address the STUN servers saw, if any. */
	publicIPv4: string | null;
	/** A public IPv6 address the STUN servers saw, if any. */
	publicIPv6: string | null;
}

const isIPv6 = (address: string) => address.includes(":");
const reflexive = (candidates: readonly Candidate[]) => candidates.filter((candidate) => candidate.type === "srflx");

/**
 * Reads three gatherings: one asking only STUN server A, one asking only B, and one asking both
 * from the same socket. If both answer and the shared socket got one public address and port,
 * the router reused the mapping for both destinations; two means it made a new one per destination.
 */
export function classifyNat(onlyA: readonly Candidate[], onlyB: readonly Candidate[], both: readonly Candidate[]): NatReport
{
	const seen = [...reflexive(onlyA), ...reflexive(onlyB), ...reflexive(both)];
	const publicIPv4 = seen.find((candidate) => !isIPv6(candidate.address))?.address ?? null;
	const publicIPv6 = seen.find((candidate) => isIPv6(candidate.address))?.address ?? null;
	if (seen.length === 0)
		return { verdict: "blocked", publicIPv4, publicIPv6 };
	const answeredA = reflexive(onlyA).length > 0;
	const answeredB = reflexive(onlyB).length > 0;
	// IPv4 is where routers translate addresses; IPv6 usually isn't translated at all.
	const shared = new Set(reflexive(both).filter((candidate) => !isIPv6(candidate.address)).map((candidate) => `${candidate.address}:${candidate.port}`));
	if (!answeredA || !answeredB || shared.size === 0)
		return { verdict: "unknown", publicIPv4, publicIPv6 };
	return { verdict: shared.size === 1 ? "easy" : "symmetric", publicIPv4, publicIPv6 };
}

/** Rough bytes of packet headers per message on a WebRTC data channel (IP, UDP, DTLS, SCTP). */
export const DATA_CHANNEL_OVERHEAD = 90;

/**
 * Runs a room of `players` players for `seconds`, all running around and shooting (and spawning
 * again when they die), and returns how many bytes a second the server sends one player, on
 * average, counting each message as it goes over the wire (see wire.ts) plus DATA_CHANNEL_OVERHEAD. Each player predicts its own
 * movement as the game's client does, so the server only sends their state back when it has to.
 */
export function measureRoomTraffic(game: GameData, arena: Arena, players: number, seconds = 2): number
{
	const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 1, map: null, suicide: false };
	const server = new GameServer(game, arena, rules);
	const ids: number[] = [];
	const clients: PlayerSim[] = [];
	let bytes = 0;
	const encoders = new Map<number, ServerEncoder>();
	const send = (id: number) => (message: ServerMessage) =>
	{
		let encoder = encoders.get(id);
		if (!encoder)
			encoders.set(id, encoder = new ServerEncoder());
		const data = encoder.encode(message);
		bytes += (typeof data === "string" ? new TextEncoder().encode(data).length : data.length) + DATA_CHANNEL_OVERHEAD;
	};
	for (let i = 0; i < players; i++)
	{
		const joined = server.join(`Player ${i + 1}`);
		ids.push(joined.id);
		clients.push(new PlayerSim(game, rules, joined.id));
	}
	server.step();
	const tics = Math.round(seconds * TICRATE);
	for (let tic = 0; tic < tics; tic++)
	{
		ids.forEach((id, i) =>
		{
			server.receive(id, { t: "spawn" }).forEach(send(id));
			const input: NetInput = sanitizeInput({
				seq: tic, forward: 1, side: tic % 40 < 20 ? 1 : -1, jump: tic % 30 === 0,
				// Everyone turns at their own pace, so they face (and hit) each other some of the time.
				yaw: (tic * (i + 1) * 0.05) % (Math.PI * 2), pitch: 0,
				// Let go once a second: a button held while spawning is ignored until it's let go.
				fire: tic % TICRATE !== 0, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: server.tick,
			});
			const client = clients[i]!;
			client.step(input, arena.world);
			input.hash = predictionHash(client.save());
			server.receive(id, { t: "input", inputs: [input] }).forEach(send(id));
		});
		server.step();
		if (server.snapshotDue)
			for (const id of ids)
			{
				const snapshot = server.snapshotFor(id);
				if (!snapshot)
					continue;
				send(id)(snapshot);
				// Every input has been run by now, so there's nothing to replay.
				if (snapshot.t === "snap" && snapshot.you)
					clients[ids.indexOf(id)]!.load(snapshot.you);
			}
	}
	return bytes / players / seconds;
}
