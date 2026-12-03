import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMap } from "../src/shared/game/arena";
import { GameData, loadGameData } from "../src/shared/game/gamedata";
import { PlayerSim, predictionHash, sanitizeInput } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { NetInput } from "../src/shared/net/protocol";
import { SnapMessage, SnapshotReader } from "../src/shared/net/snapshots";
import { joinSpawned } from "./spawn";

const arena = loadMap(readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8"), "range");
const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 1, map: null, suicide: false };

let game: GameData;

beforeAll(async () =>
{
	const root = join(__dirname, "fixtures/game");
	game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
});

function input(seq: number, extra: Partial<NetInput> = {}): NetInput
{
	return sanitizeInput({ seq, forward: 0, side: 0, jump: false, yaw: 0, pitch: 0, fire: false, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: 0, ...extra });
}

const snap = (server: GameServer, id: number) => server.snapshotFor(id) as SnapMessage;

/** A player who predicts their own movement and sends the checksum, as the game's client does. */
class PredictingClient
{
	seq = 0;
	readonly sim: PlayerSim;

	constructor(private readonly server: GameServer, readonly id: number)
	{
		this.sim = new PlayerSim(game, rules, id);
		const first = snap(server, id);
		this.sim.load(first.you!);
	}

	/** Predicts and sends one input; `hash` replaces the real checksum. */
	send(extra: Partial<NetInput> = {}, hash?: number): void
	{
		const next = input(this.seq++, { viewTick: this.server.tick, ...extra });
		this.sim.step(next, arena.world);
		next.hash = hash ?? predictionHash(this.sim.save());
		this.server.receive(this.id, { t: "input", inputs: [next] });
	}
}

describe("snapshots", () =>
{
	it("send the roster and everyone's motion once, then only what changed", () =>
	{
		const server = new GameServer(game, arena, rules);
		const a = joinSpawned(server, "A");
		const b = joinSpawned(server, "B");
		server.step();
		const first = snap(server, a);
		expect(first.roster!.map((info) => info.name)).toEqual(["A", "B"]);
		expect(first.moves.map((row) => row[0]).sort()).toEqual([a, b].sort());

		// Both idle (still sending inputs, or they'd be marked as lagging): once settled, nothing changes.
		const watcher = new PredictingClient(server, a);
		const walker = new PredictingClient(server, b);
		const tic = (walk = 0) =>
		{
			watcher.send();
			walker.send({ forward: walk });
			server.step();
			return snap(server, a);
		};
		for (let i = 0; i < 70; i++)
			tic();
		const quiet = tic();
		expect(quiet.roster).toBeUndefined();
		expect(quiet.moves).toEqual([]);

		// B walks: only B's motion comes.
		const moving = tic(1);
		expect(moving.moves.map((row) => row[0])).toEqual([b]);
		expect(moving.roster).toBeUndefined();
	});

	it("leave your own state out while your prediction is right, and send it when it's wrong", () =>
	{
		const server = new GameServer(game, arena, rules);
		const id = joinSpawned(server, "Runner");
		const client = new PredictingClient(server, id);
		for (let i = 0; i < 10; i++)
		{
			client.send({ forward: 1, side: i % 2 });
			server.step();
			expect(snap(server, id).you).toBeUndefined();
		}
		client.send({ forward: 1 }, predictionHash(client.sim.save()) ^ 1);
		server.step();
		expect(snap(server, id).you).toBeDefined();
	});

	it("are put back together by SnapshotReader into every player, including joins and leaves", () =>
	{
		const server = new GameServer(game, arena, rules);
		const a = joinSpawned(server, "A");
		const reader = new SnapshotReader();
		const read = () =>
		{
			server.step();
			return reader.read(snap(server, a));
		};
		expect(read().players.map((p) => p.name)).toEqual(["A"]);
		const b = joinSpawned(server, "B");
		const joined = read();
		expect(joined.players.map((p) => p.name)).toEqual(["A", "B"]);
		// The latest motion stays with a player while nothing about them changes.
		const where = joined.players.find((p) => p.id === b)!;
		const later = read().players.find((p) => p.id === b)!;
		expect([later.x, later.y, later.z]).toEqual([where.x, where.y, where.z]);
		server.leave(b);
		expect(read().players.map((p) => p.name)).toEqual(["A"]);
	});

	it("send your own state again whenever you spawn", () =>
	{
		const server = new GameServer(game, arena, rules);
		const id = joinSpawned(server, "Runner");
		const client = new PredictingClient(server, id);
		client.send();
		server.step();
		expect(snap(server, id).you).toBeUndefined();
		(server as unknown as { respawn(player: unknown): void }).respawn((server as unknown as { players: Map<number, unknown> }).players.get(id));
		server.step();
		expect(snap(server, id).you).toBeDefined();
	});
});
