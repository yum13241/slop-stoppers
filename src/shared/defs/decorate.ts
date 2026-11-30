// Parser for our DECORATE dialect. Differences from GZDoom's DECORATE, on purpose:
//  - sprite names can be any length ("AWMBolt") or all digits ("1911"), "####"/"#" work with or without quotes
//  - class headers can start with the kind ("Weapon SS_AWM : SS_Weapon"), not only "Actor"
//  - ZScript conveniences that cost nothing to accept: trailing semicolons, Default { },
//    States(Weapon), and { A_One(); A_Two(); } action blocks
import { Expr, parseArgs, parseExpr } from "./expr";
import { DefsError, isDigitName, Token, TokenStream, tokenize } from "./lexer";

export interface ActionCall
{
	name: string;
	args: Expr[];
	line: number;
}

export type StateItem =
	| { type: "label"; name: string; line: number }
	| {
		type: "frames";
		sprite: string;
		frames: string;
		tics: Expr;
		bright: boolean;
		fast: boolean;
		slow: boolean;
		noDelay: boolean;
		canRaise: boolean;
		offset: [Expr, Expr] | null;
		light: string | null;
		actions: ActionCall[];
		line: number;
	}
	| { type: "loop" | "wait" | "stop" | "fail"; line: number }
	| { type: "goto"; scope: string | null; label: string; offset: number; line: number };

export interface PropertyDef
{
	name: string;
	values: Expr[];
	line: number;
}

export interface FlagDef
{
	name: string;
	on: boolean;
	line: number;
}

export interface ClassDef
{
	kind: string;
	name: string;
	parent: string | null;
	replaces: string | null;
	properties: PropertyDef[];
	flags: FlagDef[];
	states: StateItem[];
	file: string;
	line: number;
}

export type DecorateItem = { type: "include"; path: string; line: number; file: string } | { type: "class"; def: ClassDef };

/** Keywords that can open a class definition; the kind picks the default parent. */
export const CLASS_KINDS = ["actor", "weapon", "ammo", "armor", "health", "powerup", "inventory"] as const;

const CONTROL_WORDS = new Set(["loop", "wait", "stop", "fail", "goto"]);
const FRAME_LETTERS = /^[A-Z\[\]\\#]+$/;

export function parseDecorate(source: string, file: string): DecorateItem[]
{
	const stream = new TokenStream(tokenize(source, file));
	const items: DecorateItem[] = [];

	while (!stream.atEnd())
	{
		const token = stream.peek();
		if (token.kind === "directive")
		{
			stream.next();
			if (token.text !== "#include")
				stream.fail(`unknown directive '${token.text}'`, token);
			items.push({ type: "include", path: stream.expectString("a file name after #include").text, line: token.line, file });
			continue;
		}

		if (token.kind === "ident" && (CLASS_KINDS as readonly string[]).includes(token.text.toLowerCase()))
		{
			items.push({ type: "class", def: parseClass(stream) });
			continue;
		}

		stream.fail(`expected a class definition (${CLASS_KINDS.join(", ")}) but found '${token.text}'`);
	}

	return items;
}

function parseClass(stream: TokenStream): ClassDef
{
	const kindToken = stream.next();
	const name = stream.expectIdent("a class name").text;
	let parent: string | null = null;
	let replaces: string | null = null;

	if (stream.acceptPunct(":"))
		parent = stream.expectIdent("a parent class name").text;
	if (stream.acceptWord("replaces"))
		replaces = stream.expectIdent("the name of the class to replace").text;
	// GZDoom allows an editor number after the header; we have no editor numbers, so skip it.
	if (stream.peek().kind === "number")
		stream.next();
	stream.acceptWord("native");

	const def: ClassDef = {
		kind: kindToken.text.toLowerCase(),
		name,
		parent,
		replaces,
		properties: [],
		flags: [],
		states: [],
		file: kindToken.file,
		line: kindToken.line,
	};

	stream.expectPunct("{");
	parseClassBody(stream, def, "}");
	return def;
}

function parseClassBody(stream: TokenStream, def: ClassDef, closer: string): void
{
	while (!stream.acceptPunct(closer))
	{
		if (stream.atEnd())
			stream.fail(`'${def.name}' is missing its closing '}'`);

		if (stream.acceptPunct(";"))
			continue;

		if (stream.isPunct("+") || stream.isPunct("-"))
		{
			const sign = stream.next();
			def.flags.push({ name: parseDottedName(stream), on: sign.text === "+", line: sign.line });
			continue;
		}

		if (stream.isWord("states") && (stream.isPunct("{", 1) || stream.isPunct("(", 1)))
		{
			stream.next();
			if (stream.acceptPunct("("))
			{
				stream.expectIdent("Actor, Weapon, Item or Overlay");
				stream.expectPunct(")");
			}
			stream.expectPunct("{");
			parseStates(stream, def.states);
			continue;
		}

		if (stream.isWord("default") && stream.isPunct("{", 1))
		{
			stream.next();
			stream.next();
			parseClassBody(stream, def, "}");
			continue;
		}

		if (stream.peek().kind === "ident")
		{
			def.properties.push(parseProperty(stream));
			continue;
		}

		stream.fail(`unexpected '${stream.peek().text}' in '${def.name}'`);
	}
}

function parseDottedName(stream: TokenStream): string
{
	let name = stream.expectIdent().text;
	while (stream.isPunct(".") && stream.peek(1).kind === "ident")
	{
		stream.next();
		name += "." + stream.next().text;
	}
	return name;
}

function parseProperty(stream: TokenStream): PropertyDef
{
	const line = stream.peek().line;
	const name = parseDottedName(stream);
	const values: Expr[] = [];

	// Values run to the end of the line, separated by commas or just spaces (Scale 1.0 1.0 1.0).
	while (stream.onSameLine() && !stream.isPunct("}") && !stream.isPunct(";"))
	{
		values.push(parseExpr(stream));
		stream.acceptPunct(",");
	}
	stream.acceptPunct(";");
	return { name, values, line };
}

function parseStates(stream: TokenStream, items: StateItem[]): void
{
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail("States block is missing its closing '}'");

		if (stream.acceptPunct(";"))
			continue;

		const token = stream.peek();

		if (token.kind === "ident" && stream.isPunct(":", 1))
		{
			stream.next();
			stream.next();
			items.push({ type: "label", name: token.text, line: token.line });
			continue;
		}

		if (token.kind === "ident" && CONTROL_WORDS.has(token.text.toLowerCase()) && isControlStatement(stream))
		{
			items.push(parseControl(stream));
			continue;
		}

		items.push(parseFrames(stream));
	}
}

// "Stop" could in theory be a sprite name; it's a control word when nothing frame-like follows it on the line.
function isControlStatement(stream: TokenStream): boolean
{
	if (stream.isWord("goto"))
		return true;
	const next = stream.peek(1);
	return next.kind === "eof" || next.line !== stream.peek().line || (next.kind === "punct" && (next.text === ";" || next.text === "}"));
}

function parseControl(stream: TokenStream): StateItem
{
	const token = stream.next();
	const word = token.text.toLowerCase();

	if (word !== "goto")
		return { type: word as "loop" | "wait" | "stop" | "fail", line: token.line };

	let scope: string | null = null;
	let label = stream.expectIdent("a state label after Goto").text;
	if (stream.acceptPunct("::"))
	{
		scope = label;
		label = stream.expectIdent("a state label").text;
	}
	while (stream.isPunct(".") && stream.peek(1).kind === "ident")
	{
		stream.next();
		label += "." + stream.next().text;
	}

	let offset = 0;
	if (stream.acceptPunct("+"))
	{
		const amount = stream.next();
		if (amount.kind !== "number" || !Number.isInteger(amount.value))
			stream.fail("expected a whole number after '+' in Goto", amount);
		offset = amount.value;
	}
	return { type: "goto", scope, label, offset, line: token.line };
}

function frameText(token: Token, stream: TokenStream, what: string): string
{
	if (token.kind === "ident" || token.kind === "string" || isDigitName(token))
		return token.text;
	stream.fail(`expected ${what} but found '${token.text}'`, token);
}

function parseFrames(stream: TokenStream): StateItem
{
	const spriteToken = stream.next();
	const sprite = frameText(spriteToken, stream, "a sprite name, a state label, or Loop/Wait/Stop/Goto");

	if (!stream.onSameLine())
		stream.fail(`'${sprite}' needs frame letters and a duration on the same line`, spriteToken);
	const framesToken = stream.next();
	const frames = frameText(framesToken, stream, "frame letters").toUpperCase();
	if (!FRAME_LETTERS.test(frames))
		stream.fail(`'${frames}' isn't valid frame letters (A-Z, or # to keep the current frame)`, framesToken);

	if (!stream.onSameLine())
		stream.fail(`'${sprite} ${frames}' needs a duration in tics`, framesToken);
	const tics = parseExpr(stream);

	const item: Extract<StateItem, { type: "frames" }> = {
		type: "frames",
		sprite,
		frames,
		tics,
		bright: false,
		fast: false,
		slow: false,
		noDelay: false,
		canRaise: false,
		offset: null,
		light: null,
		actions: [],
		line: spriteToken.line,
	};

	while (stream.onSameLine() && stream.peek().kind === "ident")
	{
		const word = stream.peek().text.toLowerCase();
		if (word === "bright" || word === "fast" || word === "slow" || word === "nodelay" || word === "canraise")
		{
			stream.next();
			const key = word === "nodelay" ? "noDelay" : word === "canraise" ? "canRaise" : word;
			item[key as "bright"] = true;
			continue;
		}
		if (word === "offset" && stream.isPunct("(", 1))
		{
			stream.next();
			const args = parseArgs(stream);
			if (args.length !== 2)
				stream.fail("Offset needs two values: Offset(x, y)", spriteToken);
			item.offset = [args[0]!, args[1]!];
			continue;
		}
		if (word === "light" && stream.isPunct("(", 1))
		{
			stream.next();
			stream.expectPunct("(");
			item.light = stream.expectString("a light name").text;
			stream.expectPunct(")");
			continue;
		}
		break;
	}

	if (stream.onSameLine())
	{
		if (stream.isPunct("{"))
			item.actions = parseActionBlock(stream);
		else if (stream.peek().kind === "ident")
			item.actions = [parseActionCall(stream)];
		else if (!stream.isPunct(";") && !stream.isPunct("}"))
			stream.fail(`unexpected '${stream.peek().text}' after '${sprite} ${frames}'`);
	}

	stream.acceptPunct(";");
	return item;
}

function parseActionCall(stream: TokenStream): ActionCall
{
	const name = stream.expectIdent("an action function").text;
	const line = stream.previous().line;
	const lower = name.toLowerCase();
	if (lower === "if" || lower === "return" || lower === "let" || lower === "for" || lower === "while")
		stream.fail(`'${name}' is ZScript; action blocks only take plain calls like { A_One(); A_Two(); }`, stream.previous());
	const args = stream.isPunct("(") ? parseArgs(stream) : [];
	return { name, args, line };
}

function parseActionBlock(stream: TokenStream): ActionCall[]
{
	stream.expectPunct("{");
	const calls: ActionCall[] = [];
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail("action block is missing its closing '}'");
		if (stream.acceptPunct(";"))
			continue;
		calls.push(parseActionCall(stream));
	}
	return calls;
}

export { DefsError };
