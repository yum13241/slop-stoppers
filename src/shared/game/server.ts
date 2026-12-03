// The authoritative game: everyone's movement and weapons, hits, health, deaths and respawns.
// It knows nothing about sockets; the room's Durable Object feeds it messages and sends what it
// returns, and the offline range runs the very same class inside the page.
//
// Each input is one tic of one player, and the client predicts by running the same steps. The
// server queues them and runs one per player per server tic. Running them as they arrive (as
// QuakeWorld did) looks jittery to everyone else: inputs come two tics at a time, so between two
// snapshots a player would move 0, 2 or 4 tics' worth. The queue is a small jitter buffer: it
// rides out inputs arriving in clumps (a slow machine runs several tics per frame), and when a
// connection hiccups and it backs up, two inputs a tic drain it. Never faster than one a tic on
// average, though, so a hacked client can't run faster than everyone else. How much cushion each
// player gets depends on how evenly their own inputs arrive: a steady connection keeps one or two.
//
// Lag switches: cutting your connection to vanish, then letting the inputs through in a burst.
// You can't move faster than real time to catch up, and while cut off you stand still where the
// server last had you, so the only thing left to gain is shots fired during the cut, which would
// be rewound to what you saw. So the server times each input against when that player's inputs
// normally arrive, and anything later than normal jitter gets no extra rewind: those shots are
// checked against where everyone was much nearer to now. High ping isn't affected; it's late
// all the time, not suddenly.
//
// Backtracking: the tic an input says it was looking at is the client's word, and a cheat could
// claim an older one on its shots, to hit where people were before they reached cover. So a shot
// gets no more rewind than that player's inputs usually claim (plus some jitter), and nobody gets
// more than MAX_REWIND, which bounds what even a client that always claims old tics can do.
import { ClientMessage, GameEvent, MotionRow, NetInput, PlayerInfo, RoomRules, ServerMessage, SNAPSHOT_INTERVAL } from "../net/protocol";
import { damageScale, WeaponEvent } from "../sim/weapons";
import { Arena } from "./arena";
import { GameData } from "./gamedata";
import { absorb, Armor, MapItem, mapItems, pickUp, respawnTics, touches } from "./items";
import { PlayerSim, predictionHash, sanitizeInput } from "./player";
import { playerBox, TraceTarget, traceBullets } from "./trace";

/**
 * Tics of catching up a player may bank: half a second, so after a connection stalls (TCP
 * resending a lost packet) the burst that follows drains quickly. Banking doesn't raise the
 * average rate.
 */
const INPUT_BUDGET = 18;
/**
 * When the queue hasn't dropped below a player's cushion for BACKLOG_WINDOW tics, it's a backlog
 * (not clumpy arrival), and inputs run two a tic until it's gone, to keep the delay down. The
 * cushion comes from how unevenly their inputs have been arriving, within these bounds.
 */
const BACKLOG_WINDOW = 35;
const MIN_CUSHION = 2;
const MAX_CUSHION = 6;
/** Inputs remembered for timing a player's connection: two seconds' worth. */
const TIMING_WINDOW = 70;
/** How much later than usual an input can run before its shots stop getting the extra rewind. */
const LATE_GRACE = 4;
/** How much further back than usual an input may say it was looking before it's not believed. */
const VIEW_GRACE = 4;
/** Without an input for this long, a player shows as lagging. */
const LAGGING_TICS = 10;
/** More than this many waiting (a second's worth), and the oldest are thrown away. */
const MAX_QUEUE = 35;
/**
 * How far back a shot may rewind everyone else, in tics (about 0.34 s): enough for pings up to
 * about 250 ms (the view delay adds the snapshot's trip, the interpolation, and the input's trip
 * and wait), and past that, high ping pays.
 */
const MAX_REWIND = 12;
/**
 * Dead players respawn when they press fire or jump, as in Doom's deathmatch, but not for the
 * first second (UZDoom's rule), so the shot you were firing as you died doesn't respawn you.
 * Joining works the same way: you wait at a spawn spot, without a body, until you press fire or
 * jump, so there's time to pick a loadout first.
 */
const RESPAWN_DELAY = 35;
/** Dummies have nobody to press anything, so they get up on their own. */
const DUMMY_RESPAWN_TICS = 88;
const MAX_NAME = 20;
/** Longer than any class name; a loadout pick past this can't be one. */
const MAX_CLASS_NAME = 64;

const round2 = (v: number) => Math.round(v * 100) / 100;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** An angle from -pi to pi: yaw keeps counting up as you turn, and only its direction matters to others. */
const wrapAngle = (a: number) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));

interface ServerPlayer
{
	id: number;
	name: string;
	sim: PlayerSim;
	health: number;
	armor: Armor;
	frags: number;
	deaths: number;
	life: number;
	dummy: boolean;
	/** Dummies: when they get up. Players: the earliest they can respawn. */
	respawnAt: number;
	/** The primary picked for the next life (a class name; checked at spawn, see loadout.ts). */
	primary: string | null;
	/** Fire and jump in the last input, so a respawn needs a fresh press, not one held since dying. */
	held: { fire: boolean; jump: boolean };
	spawnYaw: number;
	/** The last input run: what snapshots ack. */
	lastSeq: number;
	/** The checksum the client predicted for lastSeq (predictionHash), if it sent one. */
	claim: number | null;
	/** What this player's last snapshot told them, so the next only carries what changed. */
	sent: { roster: Map<number, string>; motion: Map<number, string>; life: number; started: boolean };
	/** The last input queued, to ignore repeats. */
	lastQueued: number;
	queue: NetInput[];
	/** The queue's length at the start of each recent tic, to tell a backlog from clumps. */
	queueLengths: number[];
	/** Arrival tic minus seq for recent inputs: how evenly they come (sets the cushion). */
	arrivals: number[];
	/** Run tic minus seq for recent inputs: the usual delay, to spot inputs held back. */
	runs: number[];
	/** Run tic minus the tic each recent input said it was looking at: how old its view usually is. */
	views: number[];
	lastArrival: number;
	budget: number;
	outbox: GameEvent[];
	/** Where a dummy stands; players spawn at the arena's spawn spots. */
	home: { x: number; y: number; z: number } | null;
}

export class GameServer
{
	tick = 0;
	/** Inputs thrown away because too many were waiting. */
	droppedInputs = 0;
	private nextId = 1;
	private readonly players = new Map<number, ServerPlayer>();
	/**
	 * Everyone's position in each of the last few snapshots, for rewinding shots. Only snapshot
	 * tics: those are all a client ever saw, and it interpolates between them, so the rewind must
	 * too (a player's inputs arrive in pairs, so the tics in between aren't a straight line).
	 */
	/** The map's items, and when each taken one comes back (tick). */
	readonly items: MapItem[];
	private readonly taken = new Map<number, number>();
	/** Things in the map that aren't items we can use. */
	readonly itemWarnings: string[] = [];
	private readonly history: { tick: number; positions: Map<number, { x: number; y: number; z: number; alive: boolean }> }[] = [];

	constructor(private readonly game: GameData, private readonly arena: Arena, readonly rules: RoomRules)
	{
		this.items = mapItems(arena, game.classes, this.itemWarnings);
		if (!rules.dummies)
			return;
		for (const spot of arena.dummies)
		{
			const dummy = this.add(`Dummy ${spot.model.toUpperCase()}`, true);
			dummy.home = { x: spot.x, y: spot.y, z: spot.z };
			this.respawn(dummy);
		}
	}

	get playerCount(): number
	{
		return [...this.players.values()].filter((p) => !p.dummy).length;
	}

	join(name: string, primary: string | null = null): { id: number; welcome: ServerMessage }
	{
		const player = this.add(this.uniqueName(name.trim().slice(0, MAX_NAME) || "Player"), false);
		player.primary = primary;
		const spot = this.spawnSpot(player);
		player.sim.standBy(spot.x, spot.y, spot.z, spot.yaw);
		player.spawnYaw = spot.yaw;
		this.broadcast({ e: "join", p: player.id, name: player.name });
		return { id: player.id, welcome: { t: "welcome", id: player.id, tick: this.tick, rules: this.rules, seed: player.id } };
	}

	/**
	 * The name, or if someone here already has it (ignoring case), the name with the first free
	 * number after it: "Starscream (1)", then "(2)". The name is cut short to fit the number.
	 */
	private uniqueName(name: string): string
	{
		const taken = new Set([...this.players.values()].map((p) => p.name.toLowerCase()));
		if (!taken.has(name.toLowerCase()))
			return name;
		for (let n = 1; ; n++)
		{
			const suffix = ` (${n})`;
			const candidate = `${name.slice(0, MAX_NAME - suffix.length).trimEnd()}${suffix}`;
			if (!taken.has(candidate.toLowerCase()))
				return candidate;
		}
	}

	leave(id: number): void
	{
		const player = this.players.get(id);
		if (!player)
			return;
		this.players.delete(id);
		this.broadcast({ e: "leave", p: id, name: player.name });
	}

	/** Handles one message from a player; returns anything to send straight back. */
	receive(id: number, message: ClientMessage): ServerMessage[]
	{
		const player = this.players.get(id);
		if (!player)
			return [];
		switch (message.t)
		{
			case "input":
				for (const input of message.inputs.slice(0, MAX_QUEUE))
				{
					if (!Number.isInteger(input?.seq) || input.seq <= player.lastQueued)
						continue;
					player.lastQueued = input.seq;
					player.queue.push(input);
					remember(player.arrivals, this.tick - input.seq);
					player.lastArrival = this.tick;
				}
				while (player.queue.length > MAX_QUEUE)
				{
					player.queue.shift();
					this.droppedInputs++;
				}
				return [];
			case "ping":
				return [{ t: "pong", time: message.time }];
			case "kill":
				// The kill command: only where the room allows it (offline always does).
				if (this.rules.suicide && player.sim.alive)
					this.kill(player, player, null);
				return [];
			case "spawn":
				// The loadout menu's OK button: the same as a fresh fire or jump press.
				if (!player.sim.alive && !player.dummy && this.tick >= player.respawnAt)
					this.respawn(player);
				return [];
			case "loadout":
				// Only a name, and not a long one; spawn checks it against what the class offers.
				player.primary = typeof message.primary === "string" ? message.primary.slice(0, MAX_CLASS_NAME) : null;
				return [];
			default:
				return [];
		}
	}

	/** One server tic: everyone's next input, dummies getting up, and the rewind history. */
	step(): void
	{
		this.tick++;
		for (const player of this.players.values())
		{
			player.budget = Math.min(INPUT_BUDGET, player.budget + 1);
			player.queueLengths.push(player.queue.length);
			if (player.queueLengths.length > BACKLOG_WINDOW)
				player.queueLengths.shift();
			const backlog = player.queueLengths.length === BACKLOG_WINDOW && Math.min(...player.queueLengths) >= cushion(player);
			let count = backlog ? 2 : 1;
			while (count-- > 0 && player.queue.length > 0 && player.budget >= 1)
			{
				player.budget--;
				this.runInput(player, player.queue.shift()!);
			}
			if (player.dummy && !player.sim.alive && this.tick >= player.respawnAt)
				this.respawn(player);
		}
		for (const [id, at] of this.taken)
		{
			if (this.tick >= at)
				this.taken.delete(id);
		}
		if (!this.snapshotDue)
			return;
		const positions = new Map<number, { x: number; y: number; z: number; alive: boolean }>();
		for (const player of this.players.values())
			positions.set(player.id, { ...player.sim.mover.position, alive: player.sim.alive });
		this.history.push({ tick: this.tick, positions });
		if (this.history.length > MAX_REWIND / SNAPSHOT_INTERVAL + 2)
			this.history.shift();
	}

	/** Whether this tic sends snapshots. */
	get snapshotDue(): boolean
	{
		return this.tick % SNAPSHOT_INTERVAL === 0;
	}

	/**
	 * This tic's snapshot for one player: only what changed since the last one they were sent (see
	 * the "snap" message in protocol.ts). Each call assumes the previous one was delivered.
	 */
	snapshotFor(id: number): ServerMessage | null
	{
		const player = this.players.get(id);
		if (!player)
			return null;
		const sent = player.sent;
		const roster: PlayerInfo[] = [];
		const moves: MotionRow[] = [];
		for (const p of this.players.values())
		{
			const info: PlayerInfo = {
				id: p.id, name: p.name, frags: p.frags, deaths: p.deaths, life: p.life, alive: p.sim.alive, dummy: p.dummy,
				lagging: !p.dummy && this.tick - p.lastArrival > LAGGING_TICS,
			};
			const infoKey = JSON.stringify(info);
			if (sent.roster.get(p.id) !== infoKey)
			{
				sent.roster.set(p.id, infoKey);
				roster.push(info);
			}
			const pos = p.sim.mover.position;
			const row: MotionRow = [p.id, round3(pos.x), round3(pos.y), round3(pos.z), round3(wrapAngle(p.sim.yaw)), round3(p.sim.pitch), round3(p.sim.mover.horizontalSpeed)];
			const key = row.join(",");
			if (sent.motion.get(p.id) !== key)
			{
				sent.motion.set(p.id, key);
				moves.push(row);
			}
		}
		const gone: number[] = [];
		for (const known of sent.roster.keys())
		{
			if (!this.players.has(known))
			{
				gone.push(known);
				sent.roster.delete(known);
				sent.motion.delete(known);
			}
		}

		const state = player.sim.save();
		const sendState = !sent.started || sent.life !== player.life || player.claim === null || player.claim !== predictionHash(state);
		sent.started = true;
		sent.life = player.life;
		const snap: ServerMessage = {
			t: "snap", tick: this.tick, ack: player.lastSeq, queued: player.queue.length,
			queueLow: player.queueLengths.length > 0 ? Math.min(...player.queueLengths) : 0,
			health: player.health, armor: player.armor.amount,
			moves, taken: [...this.taken.keys()], events: player.outbox.splice(0),
		};
		if (sendState)
			snap.you = { ...state, spawnYaw: player.spawnYaw };
		if (roster.length > 0)
			snap.roster = roster;
		if (gone.length > 0)
			snap.gone = gone;
		return snap;
	}

	private add(name: string, dummy: boolean): ServerPlayer
	{
		const id = this.nextId++;
		const sim = new PlayerSim(this.game, this.rules, id);
		const player: ServerPlayer = {
			id, name, sim, health: sim.maxHealth, armor: { amount: 0, savePercent: 0 }, frags: 0, deaths: 0, life: 0, dummy,
			respawnAt: 0, primary: null, held: { fire: false, jump: false }, spawnYaw: 0, lastSeq: -1, claim: null,
			sent: { roster: new Map(), motion: new Map(), life: 0, started: false }, lastQueued: -1, queue: [], queueLengths: [], arrivals: [], runs: [], views: [], lastArrival: 0, budget: INPUT_BUDGET, outbox: [], home: null,
		};
		this.players.set(id, player);
		return player;
	}

	private respawn(player: ServerPlayer): void
	{
		player.health = player.sim.maxHealth;
		player.armor = { amount: 0, savePercent: 0 };
		player.life++;
		if (player.home)
		{
			player.sim.spawn(player.home.x, player.home.y, player.home.z, 0, player.primary);
			return;
		}
		const spot = this.spawnSpot(player);
		player.sim.spawn(spot.x, spot.y, spot.z, spot.yaw, player.primary);
		player.spawnYaw = spot.yaw;
	}

	/** The spawn spot farthest from everyone alive, so nobody spawns into a fight. */
	private spawnSpot(player: ServerPlayer): { x: number; y: number; z: number; yaw: number }
	{
		const others = [...this.players.values()].filter((p) => p !== player && p.sim.alive && !p.dummy);
		let best = this.arena.spawns[0]!;
		let bestDistance = -1;
		for (const spot of this.arena.spawns)
		{
			const nearest = Math.min(Infinity, ...others.map((p) => Math.hypot(p.sim.mover.position.x - spot.x, p.sim.mover.position.z - spot.z)));
			if (nearest > bestDistance)
			{
				best = spot;
				bestDistance = nearest;
			}
		}
		return best;
	}

	private runInput(player: ServerPlayer, input: NetInput): void
	{
		player.lastSeq = input.seq;
		player.claim = typeof input.hash === "number" ? input.hash : null;
		// Late compared with this player's usual: held back (a lag switch, or a bad hiccup). Its shots
		// only get the rewind an on-time input would have had, plus some jitter.
		const delay = this.tick - input.seq;
		const late = player.runs.length > 0 ? delay - Math.min(...player.runs) : 0;
		remember(player.runs, delay);
		let viewTick = input.viewTick + Math.max(0, late - LATE_GRACE);
		// Older than this player's view usually is: not believed (backtracking), so no extra rewind.
		const age = this.tick - input.viewTick;
		if (Number.isFinite(age))
		{
			if (player.views.length > 0)
				viewTick = Math.max(viewTick, this.tick - (median(player.views) + VIEW_GRACE));
			remember(player.views, age);
		}
		const clean = sanitizeInput(input);
		const pressed = (clean.fire && !player.held.fire) || (clean.jump && !player.held.jump);
		player.held = { fire: clean.fire, jump: clean.jump };
		if (!player.sim.alive)
		{
			if (pressed && this.tick >= player.respawnAt)
				this.respawn(player);
			else
				player.sim.step(clean, this.arena.world);
			return;
		}
		const shots: HitscanEvent[] = [];
		for (const event of player.sim.step(clean, this.arena.world))
		{
			if (event.type === "sound")
			{
				// A_StartSound's defaults are left out (the client fills them in).
				const sound: Extract<GameEvent, { e: "sound" }> = { e: "sound", p: player.id, name: event.name };
				if (event.channel !== 0)
					sound.channel = event.channel;
				if (event.flags !== 0)
					sound.flags = event.flags;
				if (event.volume !== 1)
					sound.volume = event.volume;
				if (event.attenuation !== 1)
					sound.attenuation = event.attenuation;
				if (event.pitch !== 0)
					sound.pitch = event.pitch;
				this.broadcast(sound, player);
			}
			else if (event.type === "hitscan")
				shots.push(event);
		}
		if (shots.length > 0)
			this.hitscan(player, shots, viewTick);
		if (player.sim.alive)
			this.pickUpItems(player);
	}

	/** Items the player is touching after their tic, Doom's way: whatever they walked into. */
	private pickUpItems(player: ServerPlayer): void
	{
		const at = player.sim.mover.position;
		const { radius, height } = player.sim.params;
		for (const item of this.items)
		{
			if (this.taken.has(item.id) || !touches(item, at, radius, height))
				continue;
			const taker = { health: player.health, maxHealth: player.sim.maxHealth, armor: player.armor, weapon: player.sim.weapon };
			if (!pickUp(item, taker, this.game.classes))
				continue;
			player.health = taker.health;
			this.taken.set(item.id, this.tick + respawnTics(item.info));
			if (!player.dummy)
				player.outbox.push({ e: "pickup", item: item.id });
		}
	}

	/**
	 * Everything one player fired in one tic counts as one shot: the double-barrel's Fire calls
	 * A_FireBullets once per barrel, but it's one pull of the trigger, like Doom's 20-pellet SSG.
	 * Each target takes the shot's bullets that hit it as one total (one damage number, one blood
	 * burst), and every bullet can still hit a different target.
	 */
	private hitscan(shooter: ServerPlayer, shots: HitscanEvent[], viewTick: number): void
	{
		const origin = shooter.sim.eye();
		// Events are only drawn: centimeters are plenty.
		const from = origin.map(round2) as [number, number, number];
		const targets = this.targetsAt(shooter, viewTick);
		const damage = new Map<number, { total: number; points: [number, number, number][] }>();
		let fired = 0;
		for (const event of shots)
		{
			const results = traceBullets(origin, shooter.sim.yaw, shooter.sim.pitch, event.bullets, event.range, this.arena.world, targets);
			const info = this.game.classes.get(event.weapon.toLowerCase());
			fired += event.bullets.length;
			const points: number[] = [];
			results.forEach((result, i) =>
			{
				if (result.target !== null)
				{
					const entry = damage.get(result.target) ?? { total: 0, points: [] };
					entry.total += event.bullets[i]!.damage * (info ? damageScale(info, result.distance) : 1);
					entry.points.push(result.end);
					damage.set(result.target, entry);
				}
				else if (result.hitWorld)
					points.push(...result.end.map(round2));
			});
			if (points.length > 0)
				this.broadcast({ e: "impacts", p: shooter.id, from, points, damage: event.bullets[0]?.damage ?? 0 }, shooter);
		}

		const weapon = shots[0]!.weapon;
		for (const [victimId, hit] of damage)
		{
			const victim = this.players.get(victimId);
			if (!victim || !victim.sim.alive)
				continue;
			const amount = Math.round(hit.total);
			const at = hit.points.reduce((sum, p) => [sum[0] + p[0], sum[1] + p[1], sum[2] + p[2]], [0, 0, 0]).map((v) => round2(v / hit.points.length)) as [number, number, number];
			victim.health -= absorb(victim.armor, amount);
			this.broadcast({ e: "hit", p: shooter.id, victim: victim.id, at, from, damage: amount, pellets: hit.points.length, of: fired });
			if (victim.health <= 0)
				this.kill(victim, shooter, weapon);
		}
	}

	private kill(victim: ServerPlayer, killer: ServerPlayer, weapon: string | null): void
	{
		victim.health = 0;
		victim.sim.alive = false;
		victim.deaths++;
		victim.respawnAt = this.tick + (victim.dummy ? DUMMY_RESPAWN_TICS : RESPAWN_DELAY);
		// As in Doom's deathmatch, killing yourself costs a frag.
		if (killer === victim)
			killer.frags--;
		else
			killer.frags++;
		this.broadcast({ e: "kill", killer: killer.id, victim: victim.id, weapon });
	}

	/** Everyone the shooter could hit, where the shooter saw them: rewound to viewTick. */
	private targetsAt(shooter: ServerPlayer, viewTick: number): TraceTarget[]
	{
		const tick = Math.min(this.tick, Math.max(this.tick - MAX_REWIND, Number.isFinite(viewTick) ? viewTick : this.tick));
		// The snapshots on either side, as the client's interpolation picks them.
		const low = Math.floor(tick / SNAPSHOT_INTERVAL) * SNAPSHOT_INTERVAL;
		const before = this.findHistory(low);
		const after = this.findHistory(low + SNAPSHOT_INTERVAL) ?? before;
		const blend = (tick - low) / SNAPSHOT_INTERVAL;
		const targets: TraceTarget[] = [];
		for (const player of this.players.values())
		{
			if (player === shooter || !player.sim.alive)
				continue;
			const a = before?.get(player.id);
			const b = after?.get(player.id);
			// Not in the history (just joined or respawned in between): use where they are now.
			const now = player.sim.mover.position;
			const pos = a && b && a.alive && b.alive
				? { x: a.x + (b.x - a.x) * blend, y: a.y + (b.y - a.y) * blend, z: a.z + (b.z - a.z) * blend }
				: (b?.alive ? b : null) ?? now;
			targets.push({ id: player.id, box: playerBox(pos.x, pos.y, pos.z, player.sim.params.radius, player.sim.params.height) });
		}
		return targets;
	}

	private findHistory(tick: number): Map<number, { x: number; y: number; z: number; alive: boolean }> | undefined
	{
		for (let i = this.history.length - 1; i >= 0; i--)
		{
			if (this.history[i]!.tick === tick)
				return this.history[i]!.positions;
		}
		return undefined;
	}

	private broadcast(event: GameEvent, except?: ServerPlayer): void
	{
		for (const player of this.players.values())
		{
			if (player !== except && !player.dummy)
				player.outbox.push(event);
		}
	}
}

type HitscanEvent = Extract<WeaponEvent, { type: "hitscan" }>;

function remember(list: number[], value: number): void
{
	list.push(value);
	if (list.length > TIMING_WINDOW)
		list.shift();
}

/**
 * Inputs to keep waiting so a player's arrivals rarely leave the queue empty: how far their usual
 * late arrivals trail their earliest (the 75th percentile, so one hiccup doesn't count).
 */
function cushion(player: { arrivals: number[] }): number
{
	if (player.arrivals.length < 10)
		return MAX_CUSHION / 2;
	const sorted = [...player.arrivals].sort((a, b) => a - b);
	const spread = sorted[Math.floor(sorted.length * 0.75)]! - sorted[0]!;
	return Math.min(MAX_CUSHION, Math.max(MIN_CUSHION, Math.ceil(spread) + 1));
}

function median(list: number[]): number
{
	const sorted = [...list].sort((a, b) => a - b);
	return sorted[Math.floor(sorted.length / 2)]!;
}
