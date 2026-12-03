import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMap } from "../src/shared/game/arena";
import { GameData, loadGameData } from "../src/shared/game/gamedata";
import { GameServer } from "../src/shared/game/server";
import { MAX_PEERS, PeerRoom } from "../src/shared/net/peer-room";
import { ServerMessage } from "../src/shared/net/protocol";
import { SnapMessage, SnapshotReader } from "../src/shared/net/snapshots";
import { TICRATE } from "../src/shared/sim/weapons";

const arena = loadMap(readFileSync(join(__dirname, "fixtures/game/maps/range.map"), "utf8"), "range");
const rules = { selectEmpty: false, autoSwitch: false, dummies: false, inputBatch: 1, map: null, suicide: false };
const TIC_MS = 1000 / TICRATE;

let game: GameData;

beforeAll(async () =>
{
	const root = join(__dirname, "fixtures/game");
	game = await loadGameData(async (path) => readFileSync(join(root, path), "utf8"));
});

/** A room whose messages pile up per peer, as JSON text, the way they'd cross a data channel. */
function setup()
{
	const inbox = new Map<string, ServerMessage[]>();
	const dropped: string[] = [];
	const room = new PeerRoom(
		new GameServer(game, arena, rules),
		(peer, message) => inbox.set(peer, [...(inbox.get(peer) ?? []), JSON.parse(JSON.stringify(message))]),
		(peer) => dropped.push(peer),
	);
	const hello = (peer: string, name: string) => room.receive(peer, JSON.stringify({ t: "hello", name, rules }));
	const take = (peer: string) => inbox.get(peer)?.splice(0) ?? [];
	return { room, hello, take, dropped };
}

describe("a room hosted by a player", () =>
{
	it("welcomes each peer and sends them all snapshots, which add up to everyone", () =>
	{
		const { room, hello, take } = setup();
		hello("local", "Host");
		hello("abc123", "Guest");
		expect(take("local").map((m) => m.t)).toEqual(["welcome"]);
		expect(take("abc123").map((m) => m.t)).toEqual(["welcome"]);

		room.run(0);
		room.run(TIC_MS * 3);
		const snaps = take("abc123").filter((m): m is SnapMessage => m.t === "snap");
		expect(snaps.length).toBeGreaterThan(0);
		const reader = new SnapshotReader();
		const last = snaps.map((snap) => reader.read(snap)).at(-1)!;
		expect(last.players.map((p) => p.name)).toEqual(["Host", "Guest"]);
	});

	it("runs the tics due by the clock, and skips ahead after a long stall instead of bursting", () =>
	{
		const { room } = setup();
		room.run(0);
		const start = room.server.tick;
		room.run(TIC_MS * 5);
		expect(room.server.tick - start).toBe(5);
		room.run(TIC_MS * 5 + 5000);
		expect(room.server.tick - start).toBe(6);
	});

	it("takes a peer's player out when their connection closes", () =>
	{
		const { room, hello, take } = setup();
		hello("local", "Host");
		hello("abc123", "Guest");
		room.close("abc123");
		take("local");
		room.run(0);
		const reader = new SnapshotReader();
		const snap = take("local").find((m): m is SnapMessage => m.t === "snap")!;
		expect(reader.read(snap).players.map((p) => p.name)).toEqual(["Host"]);
		expect(room.peerCount).toBe(1);
	});

	it("ignores anything but hello from a peer who hasn't said it, and turns players away when full", () =>
	{
		const { room, hello, take, dropped } = setup();
		room.receive("early", JSON.stringify({ t: "ping", time: 1 }));
		room.receive("early", "not json");
		expect(take("early")).toEqual([]);
		for (let i = 0; i < MAX_PEERS; i++)
			hello(`peer${i}`, `P${i}`);
		hello("late", "Late");
		expect(take("late")).toEqual([expect.objectContaining({ t: "error" })]);
		expect(dropped).toEqual(["late"]);
	});
});
