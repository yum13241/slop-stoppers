import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMap } from "../src/shared/game/arena";
import { GameData, loadGameData } from "../src/shared/game/gamedata";
import { PlayerSim, predictionHash, sanitizeInput } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { TICRATE } from "../src/shared/sim/weapons";
import { ServerMessage } from "../src/shared/net/protocol";
import { ServerDecoder, ServerEncoder } from "../src/shared/net/wire";

const arena = loadMap(readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8"), "range");
const rules = { selectEmpty: false, autoSwitch: false, dummies: true, inputBatch: 1, map: null, suicide: false };

let game: GameData;

beforeAll(async () =>
{
	const root = join(__dirname, "fixtures/game");
	game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
});

const baseSnap = (): Extract<ServerMessage, { t: "snap" }> => ({ t: "snap", tick: 10, ack: 4, queued: 1, queueLow: 1, health: 100, armor: 0, moves: [], taken: [], events: [] });

/** Sends messages through one connection's encoder and decoder, in order. */
function roundTrip(messages: ServerMessage[]): { decoded: ServerMessage[]; bytes: number[] }
{
	const encoder = new ServerEncoder();
	const decoder = new ServerDecoder();
	const decoded: ServerMessage[] = [];
	const bytes: number[] = [];
	for (const message of messages)
	{
		const data = encoder.encode(message);
		bytes.push(data.length);
		decoded.push(decoder.decode(data));
	}
	return { decoded, bytes };
}

describe("binary snapshots", () =>
{
	it("give back every message of a game with shooting, hits and joins exactly", () =>
	{
		const server = new GameServer(game, arena, rules);
		const ids = [server.join("Alpha").id, server.join("Beta").id, server.join("Gamma, with a longer name").id];
		const clients = ids.map((id) => new PlayerSim(game, rules, id));
		const sent = new Map<number, ServerMessage[]>(ids.map((id) => [id, []]));
		// Beta is kept two meters in front of Alpha, who fires straight ahead: hits and kills for sure.
		// Gamma runs around until leaving.
		const internals = server as unknown as { players: Map<number, { sim: PlayerSim }> };
		server.step();
		for (let tic = 0; tic < 3 * TICRATE; tic++)
		{
			const alpha = internals.players.get(ids[0]!)!.sim.mover.position;
			const beta = internals.players.get(ids[1]!)!.sim.mover.position;
			beta.x = alpha.x;
			beta.y = alpha.y;
			beta.z = alpha.z - 2;
			ids.forEach((id, i) =>
			{
				sent.get(id)!.push(...server.receive(id, { t: "spawn" }));
				const input = sanitizeInput({
					seq: tic, forward: i === 2 ? 1 : 0, side: i === 2 && tic % 40 < 20 ? 1 : 0, jump: i === 2 && tic % 30 === 0,
					yaw: i === 2 ? (tic * 0.05) % (Math.PI * 2) : 0, pitch: 0,
					fire: i === 0 && tic % TICRATE !== 0, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: server.tick,
				});
				clients[i]!.step(input, arena.world);
				input.hash = predictionHash(clients[i]!.save());
				sent.get(id)!.push(...server.receive(id, { t: "input", inputs: [input] }));
			});
			if (tic === TICRATE)
				server.leave(ids[2]!);
			server.step();
			if (server.snapshotDue)
				for (const id of ids)
				{
					const snapshot = server.snapshotFor(id);
					if (snapshot)
						sent.get(id)!.push(snapshot);
				}
		}
		const kinds = new Set<string>();
		for (const messages of sent.values())
		{
			for (const message of messages)
				if (message.t === "snap")
					message.events.forEach((event) => kinds.add(event.e));
			expect(roundTrip(messages).decoded).toEqual(messages);
		}
		// What this game should have covered: someone fired, hit and killed someone, and left.
		expect([...kinds]).toEqual(expect.arrayContaining(["sound", "hit", "kill", "leave"]));
	});

	it("give back numbers the server doesn't round, negatives, -0 and every optional field", () =>
	{
		const message: ServerMessage = {
			...baseSnap(), ack: -1, health: 37.5, armor: 1 / 3,
			you: { spawnYaw: 1.25 } as never,
			roster: [{ id: 3, name: "Ünïcode 名前", frags: -2, deaths: 7, life: 4, alive: false, dummy: true, lagging: true }],
			gone: [1, 900000],
			moves: [[3, -12.345, 0, 1e-7, -0, Math.PI, 123456.789]],
			taken: [0, 5],
			events: [
				{ e: "sound", p: 3, name: "weapons/mka/fire", channel: 1, flags: 2, volume: 0.7, attenuation: 0.333333, pitch: -1 },
				{ e: "sound", p: 3, name: "weapons/mka/fire" },
				{ e: "impacts", p: 3, from: [1.25, -2, 3], points: [0.01, -0.02, 100.5, 7.123456], damage: 12.5 },
				{ e: "hit", p: 3, victim: 4, at: [1, 2, 3], from: [-1, -2, -3], damage: 40, pellets: 3, of: 8 },
				{ e: "kill", killer: 3, victim: 4, weapon: "MKA" },
				{ e: "kill", killer: 4, victim: 4, weapon: null },
				{ e: "pickup", item: 2 },
				{ e: "join", p: 5, name: "New" },
				{ e: "leave", p: 5, name: "New" },
			],
		};
		const { decoded } = roundTrip([message]);
		expect(decoded[0]).toEqual(message);
		const moves = (decoded[0] as typeof message).moves[0]!;
		expect(Object.is(moves[4], -0)).toBe(true);
	});

	it("send a repeated name once and refer to it after, per connection", () =>
	{
		const loud = (name: string): ServerMessage => ({ ...baseSnap(), events: [{ e: "sound", p: 1, name }] });
		const name = "weapons/a/rather/long/sound/name";
		const { decoded, bytes } = roundTrip([loud(name), loud(name), loud("another"), loud(name)]);
		expect(decoded.map((m) => m.t === "snap" && m.events[0]!.e === "sound" && m.events[0]!.name)).toEqual([name, name, "another", name]);
		expect(bytes[1]).toBeLessThan(bytes[0]! - name.length + 2);
		expect(bytes[3]).toBe(bytes[1]);
	});

	it("leave other messages as JSON text", () =>
	{
		const pong: ServerMessage = { t: "pong", time: 12.5 };
		expect(new ServerEncoder().encode(pong)).toBe(JSON.stringify(pong));
		expect(new ServerDecoder().decode(JSON.stringify(pong))).toEqual(pong);
	});

	it("say to reload when a message can't be read", () =>
	{
		expect(() => new ServerDecoder().decode(new Uint8Array([9]))).toThrow(/reload/);
		const data = new ServerEncoder().encode(baseSnap()) as Uint8Array;
		expect(() => new ServerDecoder().decode(data.subarray(0, data.length - 1))).toThrow(/reload/);
	});
});
