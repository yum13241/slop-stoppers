// SNDINFO-like sound definitions: logical names (what DECORATE plays) mapped to files, plus
// GZDoom's $random, $alias, $volume, $pitchset, $limit and $attenuation. Files are paths under
// the game's sounds folder instead of lump names.
import { DefsError } from "./lexer";

export interface SoundDef
{
	/** The logical name as written; lookups ignore case. */
	name: string;
	/** A file under sounds/, for a plain definition. */
	file?: string;
	/** $random: one of these logical names, picked each time it plays. */
	random?: string[];
	/** $alias: another logical name. */
	alias?: string;
	/** Unset settings come from the name this one leads to (see resolveSound). */
	volume?: number;
	/** $pitchset: a fixed playback rate, or a random one between the two each time it plays. */
	pitch?: [number, number];
	/** $limit: how many copies may play at once; starting another stops the oldest. 0 is no limit. */
	limit?: number;
	attenuation?: number;
	source: string;
	line: number;
}

export interface SoundInfo
{
	/** Keyed by lowercase logical name. */
	sounds: Map<string, SoundDef>;
	warnings: string[];
}

interface Word
{
	text: string;
	quoted: boolean;
	line: number;
}

// The shared DECORATE tokenizer splits on "/", and sound names are full of them
// (weapons/1911/fire), so SNDINFO gets its own: words, quoted strings, braces and comments.
function words(source: string, file: string): Word[]
{
	const out: Word[] = [];
	let i = 0;
	let line = 1;
	while (i < source.length)
	{
		const ch = source[i]!;
		if (ch === "\n")
		{
			line++;
			i++;
		}
		else if (ch === " " || ch === "\t" || ch === "\r" || ch === ",")
			i++;
		else if (ch === "/" && source[i + 1] === "/")
		{
			while (i < source.length && source[i] !== "\n")
				i++;
		}
		else if (ch === "/" && source[i + 1] === "*")
		{
			const end = source.indexOf("*/", i + 2);
			if (end < 0)
				throw new DefsError("unterminated /* comment", file, line);
			line += source.slice(i, end).split("\n").length - 1;
			i = end + 2;
		}
		else if (ch === "\"")
		{
			const end = source.indexOf("\"", i + 1);
			if (end < 0 || source.slice(i, end).includes("\n"))
				throw new DefsError("unterminated string", file, line);
			out.push({ text: source.slice(i + 1, end), quoted: true, line });
			i = end + 1;
		}
		else if (ch === "{" || ch === "}")
		{
			out.push({ text: ch, quoted: false, line });
			i++;
		}
		else
		{
			const start = i;
			while (i < source.length && !/[\s"{},]/.test(source[i]!) && !source.startsWith("//", i))
				i++;
			out.push({ text: source.slice(start, i), quoted: false, line });
		}
	}
	return out;
}

export function parseSndInfo(source: string, file: string): SoundInfo
{
	const list = words(source, file);
	const sounds = new Map<string, SoundDef>();
	const warnings: string[] = [];
	let i = 0;

	const fail = (message: string, line: number): never => { throw new DefsError(message, file, line); };
	const take = (what: string, after: Word): Word =>
	{
		const word = list[i];
		if (!word || word.line !== after.line || (!word.quoted && (word.text === "{" || word.text === "}")))
			fail(`expected ${what} after '${after.text}'`, after.line);
		i++;
		return word!;
	};
	const takeNumber = (what: string, after: Word): number =>
	{
		const word = take(what, after);
		const value = Number(word.text);
		if (word.quoted || !Number.isFinite(value))
			fail(`expected ${what} but found '${word.text}'`, word.line);
		return value;
	};
	const define = (name: Word): SoundDef =>
	{
		const key = name.text.toLowerCase();
		let def = sounds.get(key);
		if (!def)
		{
			def = { name: name.text, source: file, line: name.line };
			sounds.set(key, def);
		}
		return def;
	};
	// A later definition replaces what an earlier one pointed at, like GZDoom, but keeps settings.
	const point = (def: SoundDef, target: Pick<SoundDef, "file" | "random" | "alias">, line: number) =>
	{
		delete def.file;
		delete def.random;
		delete def.alias;
		Object.assign(def, target);
		def.line = line;
	};

	while (i < list.length)
	{
		const word = list[i++]!;
		if (word.quoted || word.text === "{" || word.text === "}")
			fail(`expected a sound name or a $directive but found '${word.text}'`, word.line);

		if (!word.text.startsWith("$"))
		{
			const target = take("a file name", word);
			point(define(word), { file: target.text.replace(/^\/+/, "") }, word.line);
			continue;
		}

		switch (word.text.toLowerCase())
		{
			case "$random":
			{
				const def = define(take("a sound name", word));
				const open = list[i++];
				if (!open || open.quoted || open.text !== "{")
					fail("expected '{' after $random's name", word.line);
				const members: string[] = [];
				for (;;)
				{
					const member = list[i++];
					if (!member)
						fail("$random is missing its closing '}'", word.line);
					if (!member!.quoted && member!.text === "}")
						break;
					members.push(member!.text);
				}
				if (members.length === 0)
					fail(`$random ${def.name} has no sounds`, word.line);
				point(def, { random: members }, word.line);
				break;
			}
			case "$alias":
			{
				const def = define(take("a sound name", word));
				point(def, { alias: take("the sound it stands for", word).text }, word.line);
				break;
			}
			case "$volume":
				define(take("a sound name", word)).volume = takeNumber("a volume", word);
				break;
			case "$attenuation":
				define(take("a sound name", word)).attenuation = takeNumber("an attenuation", word);
				break;
			case "$limit":
				define(take("a sound name", word)).limit = Math.max(0, Math.floor(takeNumber("a count", word)));
				break;
			case "$pitchset":
			{
				const def = define(take("a sound name", word));
				const low = takeNumber("a pitch", word);
				const next = list[i];
				const high = next && next.line === word.line && !next.quoted && next.text !== "}" ? takeNumber("a pitch", word) : low;
				def.pitch = [Math.min(low, high), Math.max(low, high)];
				break;
			}
			default:
				warnings.push(`${file}:${word.line}: ${word.text} isn't supported; ignored`);
				while (i < list.length && list[i]!.line === word.line)
					i++;
		}
	}

	// Typos in names should fail when the file loads, not stay silent in a firefight.
	for (const def of sounds.values())
	{
		for (const target of def.random ?? (def.alias ? [def.alias] : []))
		{
			if (!sounds.has(target.toLowerCase()))
				fail(`${def.name} refers to '${target}', which isn't defined`, def.line);
		}
		if (!def.file && !def.random && !def.alias)
			fail(`${def.name} has settings but no file`, def.line);
	}
	return { sounds, warnings };
}

export interface ResolvedSound
{
	file: string;
	volume: number;
	pitch: number;
	/** 0: no limit. */
	limit: number;
	attenuation: number;
}

/**
 * Follows $alias and $random down to a file. Settings on the name being played win over the ones
 * it leads to, so "$volume weapons/izh43/fire 0.8" applies whichever $random member gets picked.
 * pick(n) returns an index below n; the caller decides where randomness comes from.
 */
export function resolveSound(info: SoundInfo, name: string, pick: (count: number) => number): ResolvedSound | null
{
	let def = info.sounds.get(name.toLowerCase());
	let volume: number | undefined, pitch: [number, number] | undefined, limit: number | undefined, attenuation: number | undefined;
	for (let depth = 0; def && depth < 32; depth++)
	{
		volume ??= def.volume;
		pitch ??= def.pitch;
		limit ??= def.limit;
		attenuation ??= def.attenuation;
		if (def.file)
		{
			const [low, high] = pitch ?? [1, 1];
			return { file: def.file, volume: volume ?? 1, pitch: low + (high - low) * (pick(1 << 16) / (1 << 16)), limit: limit ?? 0, attenuation: attenuation ?? 1 };
		}
		const next: string = def.random ? def.random[pick(def.random.length)]! : def.alias!;
		def = info.sounds.get(next.toLowerCase());
	}
	return null;
}
