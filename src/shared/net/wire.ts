// How server messages go over the wire. Snapshots, which are nearly all of the traffic, are
// binary; everything else is JSON text, and so is everything the client sends. A connection uses
// one ServerEncoder on the server's side and one ServerDecoder on the client's, for as long as it
// lasts: strings that repeat (sound and weapon names) are sent once and then referred to by
// number, so the two have to see every message, in order, as they already must for snapshot deltas.
//
// A binary snapshot, in order (see "snap" in protocol.ts for what each field means):
//   kind byte (SNAP); tick, ack, queued, queueLow, health, armor; a byte saying which of you,
//   roster and gone follow; you (JSON text), roster, gone; moves; taken; events.
// Whole numbers are LEB128 varints. Other numbers are written by num(): as a varint of the value
// times a scale (1000 for positions and angles, 100 for hit points) when that's exact, which it is
// for what the server rounds, and as a 64-bit float when it isn't, so decoding always gives back
// exactly what was encoded.
import { GameEvent, MotionRow, PlayerInfo, ServerMessage } from "./protocol";

/** The first byte of a binary snapshot. Anything else is a message this code doesn't know. */
const SNAP = 1;
const HAS_YOU = 1, HAS_ROSTER = 2, HAS_GONE = 4;
const EVENT_KINDS = ["sound", "impacts", "hit", "kill", "pickup", "join", "leave"] as const;
const SOUND_FIELDS = ["channel", "flags", "volume", "attenuation", "pitch"] as const;
const ALIVE = 1, DUMMY = 2, LAGGING = 4;

type Snap = Extract<ServerMessage, { t: "snap" }>;
type Vec3 = [number, number, number];

/** Raw bytes to put on the wire: a string for JSON, bytes for a binary snapshot. */
export type WireData = string | Uint8Array<ArrayBuffer>;

export class ServerEncoder
{
	private readonly strings = new Map<string, number>();

	encode(message: ServerMessage): WireData
	{
		if (message.t !== "snap")
			return JSON.stringify(message);
		const out = new Writer(this.strings);
		out.byte(SNAP);
		out.uint(message.tick);
		out.num(message.ack, 1);
		out.uint(message.queued);
		out.uint(message.queueLow);
		out.num(message.health, 1);
		out.num(message.armor, 1);
		out.byte((message.you ? HAS_YOU : 0) | (message.roster ? HAS_ROSTER : 0) | (message.gone ? HAS_GONE : 0));
		if (message.you)
			out.text(JSON.stringify(message.you));
		if (message.roster)
		{
			out.uint(message.roster.length);
			for (const info of message.roster)
			{
				out.uint(info.id);
				out.text(info.name);
				out.num(info.frags, 1);
				out.num(info.deaths, 1);
				out.uint(info.life);
				out.byte((info.alive ? ALIVE : 0) | (info.dummy ? DUMMY : 0) | (info.lagging ? LAGGING : 0));
			}
		}
		if (message.gone)
			out.uints(message.gone);
		out.uint(message.moves.length);
		for (const [id, x, y, z, yaw, pitch, speed] of message.moves)
		{
			out.uint(id);
			for (const value of [x, y, z, yaw, pitch, speed])
				out.num(value, 1000);
		}
		out.uints(message.taken);
		out.uint(message.events.length);
		for (const event of message.events)
			writeEvent(out, event);
		return out.finish();
	}
}

export class ServerDecoder
{
	private readonly strings: string[] = [];

	decode(data: string | ArrayBuffer | Uint8Array): ServerMessage
	{
		if (typeof data === "string")
			return JSON.parse(data) as ServerMessage;
		const input = new Reader(data instanceof Uint8Array ? data : new Uint8Array(data), this.strings);
		const kind = input.byte();
		if (kind !== SNAP)
			throw new Error(`unknown binary message (kind ${kind}): the page and the server are different versions; reload`);
		const tick = input.uint();
		const ack = input.num(1);
		const queued = input.uint();
		const queueLow = input.uint();
		const health = input.num(1);
		const armor = input.num(1);
		const has = input.byte();
		const snap: Snap = { t: "snap", tick, ack, queued, queueLow, health, armor, moves: [], taken: [], events: [] };
		if (has & HAS_YOU)
			snap.you = JSON.parse(input.text()) as Snap["you"];
		if (has & HAS_ROSTER)
		{
			const roster: PlayerInfo[] = [];
			for (let n = input.uint(); n > 0; n--)
			{
				const id = input.uint(), name = input.text(), frags = input.num(1), deaths = input.num(1), life = input.uint(), flags = input.byte();
				roster.push({ id, name, frags, deaths, life, alive: (flags & ALIVE) !== 0, dummy: (flags & DUMMY) !== 0, lagging: (flags & LAGGING) !== 0 });
			}
			snap.roster = roster;
		}
		if (has & HAS_GONE)
			snap.gone = input.uints();
		for (let n = input.uint(); n > 0; n--)
		{
			const row = [input.uint()] as unknown as MotionRow;
			for (let i = 0; i < 6; i++)
				row.push(input.num(1000));
			snap.moves.push(row);
		}
		snap.taken = input.uints();
		for (let n = input.uint(); n > 0; n--)
			snap.events.push(readEvent(input));
		if (!input.done)
			throw new Error("a binary snapshot had bytes left over: the page and the server are different versions; reload");
		return snap;
	}
}

function writeEvent(out: Writer, event: GameEvent): void
{
	out.byte(EVENT_KINDS.indexOf(event.e));
	switch (event.e)
	{
		case "sound":
		{
			out.uint(event.p);
			out.ref(event.name);
			let present = 0;
			SOUND_FIELDS.forEach((field, bit) =>
			{
				if (event[field] !== undefined)
					present |= 1 << bit;
			});
			out.byte(present);
			for (const field of SOUND_FIELDS)
			{
				const value = event[field];
				if (value !== undefined)
					out.num(value, 1000);
			}
			return;
		}
		case "impacts":
			out.uint(event.p);
			out.vec(event.from, 100);
			out.uint(event.points.length);
			for (const value of event.points)
				out.num(value, 100);
			out.num(event.damage, 1);
			return;
		case "hit":
			out.uint(event.p);
			out.uint(event.victim);
			out.vec(event.at, 100);
			out.vec(event.from, 100);
			out.num(event.damage, 1);
			out.uint(event.pellets);
			out.uint(event.of);
			return;
		case "kill":
			out.uint(event.killer);
			out.uint(event.victim);
			out.byte(event.weapon === null ? 0 : 1);
			if (event.weapon !== null)
				out.ref(event.weapon);
			return;
		case "pickup":
			out.uint(event.item);
			return;
		case "join":
		case "leave":
			out.uint(event.p);
			out.text(event.name);
			return;
	}
}

function readEvent(input: Reader): GameEvent
{
	const kind = EVENT_KINDS[input.byte()];
	switch (kind)
	{
		case "sound":
		{
			const event: Extract<GameEvent, { e: "sound" }> = { e: "sound", p: input.uint(), name: input.ref() };
			const present = input.byte();
			SOUND_FIELDS.forEach((field, bit) =>
			{
				if (present & (1 << bit))
					event[field] = input.num(1000);
			});
			return event;
		}
		case "impacts":
		{
			const p = input.uint(), from = input.vec(100);
			const points: number[] = [];
			for (let n = input.uint(); n > 0; n--)
				points.push(input.num(100));
			return { e: "impacts", p, from, points, damage: input.num(1) };
		}
		case "hit":
		{
			const p = input.uint(), victim = input.uint(), at = input.vec(100), from = input.vec(100);
			return { e: "hit", p, victim, at, from, damage: input.num(1), pellets: input.uint(), of: input.uint() };
		}
		case "kill":
		{
			const killer = input.uint(), victim = input.uint();
			return { e: "kill", killer, victim, weapon: input.byte() === 0 ? null : input.ref() };
		}
		case "pickup":
			return { e: "pickup", item: input.uint() };
		case "join":
		case "leave":
			return { e: kind, p: input.uint(), name: input.text() };
		default:
			throw new Error("unknown event in a binary snapshot: the page and the server are different versions; reload");
	}
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class Writer
{
	private bytes = new Uint8Array(256);
	private length = 0;
	private readonly view8 = new DataView(new ArrayBuffer(8));

	constructor(private readonly strings: Map<string, number>)
	{
	}

	byte(value: number): void
	{
		if (this.length === this.bytes.length)
		{
			const bigger = new Uint8Array(this.bytes.length * 2);
			bigger.set(this.bytes);
			this.bytes = bigger;
		}
		this.bytes[this.length++] = value;
	}

	/** A whole number, 0 or more, up to 2^53. Arithmetic rather than bit operations, which stop at 32 bits. */
	uint(value: number): void
	{
		while (value >= 0x80)
		{
			this.byte((value % 0x80) | 0x80);
			value = Math.floor(value / 0x80);
		}
		this.byte(value);
	}

	uints(values: readonly number[]): void
	{
		this.uint(values.length);
		for (const value of values)
			this.uint(value);
	}

	/**
	 * Any number. value * scale as a varint when that's a whole number and gives back exactly
	 * value (the lowest bit says the sign; the next, that it's this form), otherwise a 64-bit float.
	 */
	num(value: number, scale: number): void
	{
		const scaled = Math.round(value * scale);
		if (scaled / scale === value && Math.abs(scaled) < 2 ** 50 && !Object.is(value, -0))
		{
			this.uint((Math.abs(scaled) * 2 + (scaled < 0 ? 1 : 0)) * 2);
			return;
		}
		this.uint(1);
		this.view8.setFloat64(0, value, true);
		for (let i = 0; i < 8; i++)
			this.byte(this.view8.getUint8(i));
	}

	vec(value: readonly number[], scale: number): void
	{
		for (let i = 0; i < 3; i++)
			this.num(value[i]!, scale);
	}

	text(value: string): void
	{
		const bytes = encoder.encode(value);
		this.uint(bytes.length);
		for (const b of bytes)
			this.byte(b);
	}

	/** A string that repeats: its number once it has been sent, otherwise 0 and the text. */
	ref(value: string): void
	{
		const known = this.strings.get(value);
		if (known !== undefined)
		{
			this.uint(known + 1);
			return;
		}
		this.strings.set(value, this.strings.size);
		this.uint(0);
		this.text(value);
	}

	finish(): Uint8Array<ArrayBuffer>
	{
		return this.bytes.slice(0, this.length);
	}
}

class Reader
{
	private at = 0;
	private readonly view: DataView;

	constructor(private readonly bytes: Uint8Array, private readonly strings: string[])
	{
		this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	}

	get done(): boolean
	{
		return this.at === this.bytes.length;
	}

	byte(): number
	{
		if (this.at >= this.bytes.length)
			throw new Error("a binary snapshot ended early: the page and the server are different versions; reload");
		return this.bytes[this.at++]!;
	}

	uint(): number
	{
		let value = 0, scale = 1, b: number;
		do
		{
			b = this.byte();
			value += (b & 0x7f) * scale;
			scale *= 0x80;
		} while (b & 0x80);
		return value;
	}

	uints(): number[]
	{
		const values: number[] = [];
		for (let n = this.uint(); n > 0; n--)
			values.push(this.uint());
		return values;
	}

	num(scale: number): number
	{
		const head = this.uint();
		if (head === 1)
		{
			const value = this.view.getFloat64(this.at, true);
			this.at += 8;
			return value;
		}
		const magnitude = Math.floor(head / 4);
		const negative = Math.floor(head / 2) % 2 === 1;
		return (negative ? -magnitude : magnitude) / scale;
	}

	vec(scale: number): Vec3
	{
		return [this.num(scale), this.num(scale), this.num(scale)];
	}

	text(): string
	{
		const length = this.uint();
		const value = decoder.decode(this.bytes.subarray(this.at, this.at + length));
		this.at += length;
		return value;
	}

	ref(): string
	{
		const head = this.uint();
		if (head === 0)
		{
			const value = this.text();
			this.strings.push(value);
			return value;
		}
		const known = this.strings[head - 1];
		if (known === undefined)
			throw new Error("a binary snapshot named a string it never sent: the page and the server are different versions; reload");
		return known;
	}
}
