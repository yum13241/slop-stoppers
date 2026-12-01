// Reads .map files, the brush map format of Quake and of TrenchBroom (and Quake 2/3 editors). Both
// face layouts are understood: Quake's original (offsets, rotation and scale after the texture
// name) and Valve 220 (texture axes in brackets). Quake 3's brushDef and patchDef blocks are
// skipped. Coordinates stay in the file's units and axes (Quake's: z up); see arena.ts for ours.

export interface MapPoint
{
	x: number;
	y: number;
	z: number;
}

export interface MapSide
{
	points: [MapPoint, MapPoint, MapPoint];
	texture: string;
}

export interface MapBrush
{
	sides: MapSide[];
	/** Where the brush starts in the file, for error messages. */
	line: number;
}

export interface MapEntity
{
	properties: Map<string, string>;
	brushes: MapBrush[];
	line: number;
}

export interface ParsedMap
{
	entities: MapEntity[];
	/** Things read but not used, like Quake 3 patches. */
	warnings: string[];
}

interface Token
{
	text: string;
	quoted: boolean;
	line: number;
}

const PUNCTUATION = new Set(["{", "}", "(", ")", "[", "]"]);
/** Characters that end a bare word: whitespace, quotes and punctuation. */
const WORD_END = new Set([..." \t\r\n\"{}()[]"].map((c) => c.charCodeAt(0)));

function tokenize(text: string): Token[]
{
	const tokens: Token[] = [];
	let line = 1;
	let i = 0;
	while (i < text.length)
	{
		const c = text[i]!;
		if (c === "\n")
		{
			line++;
			i++;
		}
		else if (c === " " || c === "\t" || c === "\r")
			i++;
		else if (c === "/" && text[i + 1] === "/")
		{
			while (i < text.length && text[i] !== "\n")
				i++;
		}
		else if (c === "\"")
		{
			const end = text.indexOf("\"", i + 1);
			if (end < 0)
				throw new Error(`line ${line}: unterminated string`);
			const value = text.slice(i + 1, end);
			tokens.push({ text: value, quoted: true, line });
			line += value.split("\n").length - 1;
			i = end + 1;
		}
		else if (PUNCTUATION.has(c))
		{
			tokens.push({ text: c, quoted: false, line });
			i++;
		}
		else
		{
			const start = i;
			while (i < text.length && !WORD_END.has(text.charCodeAt(i)))
				i++;
			tokens.push({ text: text.slice(start, i), quoted: false, line });
		}
	}
	return tokens;
}

export function parseMap(text: string): ParsedMap
{
	const tokens = tokenize(text);
	const warnings: string[] = [];
	let at = 0;
	const peek = () => tokens[at];
	const next = (): Token =>
	{
		const token = tokens[at++];
		if (!token)
			throw new Error("unexpected end of file");
		return token;
	};
	const fail = (token: Token, message: string): never =>
	{
		throw new Error(`line ${token.line}: ${message}`);
	};
	const expect = (text: string) =>
	{
		const token = next();
		if (token.quoted || token.text !== text)
			fail(token, `expected "${text}", found "${token.text}"`);
	};
	const number = (): number =>
	{
		const token = next();
		const value = Number(token.text);
		if (token.quoted || token.text === "" || !Number.isFinite(value))
			fail(token, `expected a number, found "${token.text}"`);
		return value;
	};
	const isNumber = (token: Token | undefined) => !!token && !token.quoted && token.text !== "" && Number.isFinite(Number(token.text));

	const point = (): MapPoint =>
	{
		expect("(");
		const p = { x: number(), y: number(), z: number() };
		expect(")");
		return p;
	};

	/** Skips a { ... } block whose opening brace has been read. */
	const skipBlock = () =>
	{
		let depth = 1;
		while (depth > 0)
		{
			const token = next();
			if (!token.quoted && token.text === "{")
				depth++;
			else if (!token.quoted && token.text === "}")
				depth--;
		}
	};

	const entities: MapEntity[] = [];
	while (peek())
	{
		const open = next();
		if (open.quoted || open.text !== "{")
			fail(open, `expected "{" to start an entity, found "${open.text}"`);
		const entity: MapEntity = { properties: new Map(), brushes: [], line: open.line };
		for (;;)
		{
			const token = next();
			if (token.quoted)
			{
				const value = next();
				if (!value.quoted)
					fail(value, `expected a quoted value for "${token.text}"`);
				entity.properties.set(token.text, value.text);
			}
			else if (token.text === "}")
				break;
			else if (token.text === "{")
			{
				const kind = peek();
				if (kind && !kind.quoted && !PUNCTUATION.has(kind.text))
				{
					// patchDef2, brushDef and friends: "name { ... }".
					next();
					expect("{");
					skipBlock();
					expect("}");
					warnings.push(`line ${kind.line}: skipped a ${kind.text}`);
					continue;
				}
				const brush: MapBrush = { sides: [], line: token.line };
				while (peek()?.text !== "}" || peek()?.quoted)
				{
					const points: [MapPoint, MapPoint, MapPoint] = [point(), point(), point()];
					const texture = next();
					if (!texture.quoted && PUNCTUATION.has(texture.text))
						fail(texture, "expected a texture name");
					if (!peek()?.quoted && peek()?.text === "[")
					{
						// Valve 220: [ ux uy uz offset ] [ vx vy vz offset ] rotation scaleX scaleY
						for (let axis = 0; axis < 2; axis++)
						{
							expect("[");
							for (let k = 0; k < 4; k++)
								number();
							expect("]");
						}
					}
					// Offsets, rotation, scale, and Quake 2/3's content flags: all numbers up to the next face.
					while (isNumber(peek()))
						next();
					brush.sides.push({ points, texture: texture.text });
				}
				expect("}");
				entity.brushes.push(brush);
			}
			else
				fail(token, `unexpected "${token.text}" in an entity`);
		}
		entities.push(entity);
	}
	return { entities, warnings };
}
