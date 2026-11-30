import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { ClassInfo, compileClasses, loadDecorate } from "../src/shared/defs/compile";
import { rangeArena } from "../src/shared/game/arena";
import { PlayerSim, predictionMatches, sanitizeInput } from "../src/shared/game/player";
import { GameServer } from "../src/shared/game/server";
import { NetInput, PredictedState, ServerMessage } from "../src/shared/net/protocol";
import { KNOWN_WEAPON_ACTIONS, WEAPON_CONSTANTS } from "../src/shared/sim/weapons";

let classes: Map<string, ClassInfo>;
const rules = { selectEmpty: false, autoSwitch: false, dummies: false };

beforeAll(async () =>
{
	const root = join(__dirname, "../public/game");
	const defs = await loadDecorate("decorate.txt", async (path) => readFileSync(join(root, path), "utf8"));
	classes = compileClasses(defs, { knownActions: KNOWN_WEAPON_ACTIONS, constants: WEAPON_CONSTANTS }).classes;
});

function input(seq: number, extra: Partial<NetInput> = {}): NetInput
{
	return { seq, forward: 0, side: 0, jump: false, yaw: 0, pitch: 0, fire: false, alt: false, zoom: false, reload: false, moveClass: 0, viewTick: 0, ...extra };
}

type Snap = Extract<ServerMessage, { t: "snap" }>;
const snap = (server: GameServer, id: number) => server.snapshotFor(id) as Snap;

/** A server, with each player standing where we put them (by stepping them there for real). */
function room(...names: string[]): { server: GameServer; ids: number[] }
{
	const server = new GameServer(classes, rangeArena(), rules);
	const ids = names.map((name) => server.join(name).id);
	return { server, ids };
}

/** Sends idle inputs until the spawn weapon is up (weapons only advance on their owner's inputs). */
function ready(server: GameServer, id: number): number
{
	for (let seq = 0; seq < 12; seq++)
	{
		server.receive(id, { t: "input", inputs: [input(seq)] });
		server.step();
	}
	return 12;
}

describe("game server", () =>
{
	it("runs a client's inputs exactly as the client predicted them", () =>
	{
		const { server, ids: [id] } = room("A");
		const client = new PlayerSim(classes, rules, 0);
		client.load(snap(server, id!).you);

		const inputs: NetInput[] = [];
		for (let seq = 0; seq < 120; seq++)
			inputs.push(input(seq, { forward: 1, side: seq % 40 < 20 ? 1 : -1, jump: seq % 30 === 0, yaw: seq * 0.02, fire: seq % 20 < 3, select: seq === 50 ? "SS_AKM" : undefined }));

		const predicted: PredictedState[] = [];
		for (const i of inputs)
		{
			client.step(sanitizeInput(i), rangeArena().solids);
			predicted.push(client.save());
		}
		// Sent in pairs, with server tics in between, like a real connection.
		for (let i = 0; i < inputs.length; i += 2)
		{
			server.receive(id!, { t: "input", inputs: inputs.slice(i, i + 2) });
			server.step();
			server.step();
		}
		const result = snap(server, id!);
		expect(result.ack).toBe(119);
		expect(predictionMatches(predicted[119]!, result.you)).toBe(true);
		expect(result.you.weapon.ready).toBe("SS_AKM");
	});

	it("traces shots against where the shooter saw the target, up to 0.6 s back", () =>
	{
		const { server, ids: [shooter, target] } = room("Shooter", "Target");
		// Shooter at the first spawn (0, 8) facing -Z; the target spawns elsewhere. Walk the target
		// in front of the shooter, record that, then move it away.
		const sims = (server as unknown as { players: Map<number, { sim: PlayerSim }> }).players;
		sims.get(target!)!.sim.mover.position.x = 0;
		sims.get(target!)!.sim.mover.position.z = 0;
		// Clients only ever see snapshot tics (every second one).
		server.step();
		server.step();
		const sawItAt = server.tick;
		sims.get(target!)!.sim.mover.position.x = 5;
		for (let i = 0; i < 5; i++)
			server.step();

		const seq = ready(server, shooter!);
		// The 1911's first shot is exact: straight down -Z, through where the target was.
		server.receive(shooter!, { t: "input", inputs: [input(seq, { fire: true, viewTick: sawItAt })] });
		expect(snap(server, target!).you.alive).toBe(true);
		const hits = snap(server, shooter!).events.filter((e) => e.e === "hit");
		expect(hits).toHaveLength(1);
		expect(snap(server, target!).players.find((p) => p.id === target)!.health).toBe(100 - 16);

		// Seen where it is now, the same shot misses.
		for (let i = 1; i <= 20; i++)
		{
			server.receive(shooter!, { t: "input", inputs: [input(seq + i)] });
			server.step();
		}
		server.receive(shooter!, { t: "input", inputs: [input(seq + 21, { fire: true, viewTick: server.tick })] });
		expect(snap(server, shooter!).events.filter((e) => e.e === "hit")).toHaveLength(0);
	});

	it("kills and counts the frag; the dead respawn on a fresh fire or jump, after a second", () =>
	{
		const { server, ids: [shooter, target] } = room("Shooter", "Target");
		const sims = (server as unknown as { players: Map<number, { sim: PlayerSim; health: number }> }).players;
		sims.get(target!)!.sim.mover.position.x = 0;
		sims.get(target!)!.sim.mover.position.z = 2;
		sims.get(target!)!.health = 10;
		const seq = ready(server, shooter!);
		// The target is holding fire as it dies.
		server.receive(target!, { t: "input", inputs: [input(0, { fire: true })] });
		server.receive(shooter!, { t: "input", inputs: [input(seq, { fire: true, viewTick: server.tick })] });
		const events = snap(server, shooter!).events;
		expect(events.find((e) => e.e === "kill")).toMatchObject({ killer: shooter, victim: target });
		expect(snap(server, target!).you.alive).toBe(false);
		expect(snap(server, target!).players.find((p) => p.id === shooter)!.frags).toBe(1);

		let next = 1;
		const press = (extra: Partial<NetInput>) =>
		{
			server.receive(target!, { t: "input", inputs: [input(next++, extra)] });
			return snap(server, target!).you.alive;
		};
		// Still holding the trigger from before: not a fresh press, however long it's held.
		for (let i = 0; i < 40; i++)
		{
			server.step();
			expect(press({ fire: true })).toBe(false);
		}
		press({});
		// Nobody respawns on a timer.
		for (let i = 0; i < 200; i++)
			server.step();
		expect(press({})).toBe(false);
		expect(press({ jump: true })).toBe(true);
		const after = snap(server, target!);
		expect(after.you.health).toBe(100);
		expect(after.players.find((p) => p.id === target)!.life).toBe(2);
	});

	it("doesn't respawn on a press in the first second", () =>
	{
		const { server, ids: [shooter, target] } = room("Shooter", "Target");
		const sims = (server as unknown as { players: Map<number, { sim: PlayerSim; health: number }> }).players;
		sims.get(target!)!.sim.mover.position.x = 0;
		sims.get(target!)!.sim.mover.position.z = 2;
		sims.get(target!)!.health = 10;
		const seq = ready(server, shooter!);
		server.receive(shooter!, { t: "input", inputs: [input(seq, { fire: true, viewTick: server.tick })] });
		for (let i = 0; i < 30; i++)
			server.step();
		server.receive(target!, { t: "input", inputs: [input(0, { fire: true })] });
		expect(snap(server, target!).you.alive).toBe(false);
	});

	it("applies at most one input per server tic, banking a few, and acks the dropped ones", () =>
	{
		const { server, ids: [id] } = room("A");
		server.receive(id!, { t: "input", inputs: Array.from({ length: 30 }, (_, i) => input(i, { forward: 1 })) });
		const result = snap(server, id!);
		expect(result.ack).toBe(29);
		// 18 banked inputs' worth of running, not 30.
		const reference = new GameServer(classes, rangeArena(), rules);
		const refId = reference.join("B").id;
		reference.receive(refId, { t: "input", inputs: Array.from({ length: 18 }, (_, i) => input(i, { forward: 1 })) });
		expect(snap(reference, refId).you.mover.position.z).toBeCloseTo(result.you.mover.position.z, 6);
	});
});
