// Parser for our DECORATE dialect. A class is written one of two ways:
//  - "Actor X : Parent": DECORATE. Properties and flags straight in the body; ZScript's additions
//    (Default { }, States(Weapon), action functions, named arguments) are errors. A ';' outside
//    { } is an error, as in UZDoom ("Unexpected ';'"). A call with no arguments is written bare
//    (A_ReFire, not A_ReFire()), and flags can be short (+NOALERT).
//  - "class X : Parent": ZScript's header. The parent is required (UZDoom's default, Object,
//    isn't an actor). Properties and flags go in Default { }, and action functions
//    (action void A_Name(int x = 1) { A_One(x); }) and named arguments work. The states are
//    still DECORATE's: no if, variables or return. Lines end with semicolons where UZDoom's ZScript
//    grammar wants them: properties, frames (TNT1 A 1 A_ReFire();), Stop, Loop, Wait, Fail and Goto.
//    Labels, flags, a frame's { } block and function declarations don't take one. Calls always
//    have parentheses, and flags a class declares (Inventory's, Weapon's, ...) are written out in
//    full (+WEAPON.NOALERT), as ZScript requires.
// In both: sprite names can be any length ("AWMBolt") or all digits ("1911", "####"/"#" with or
// without quotes), and { A_One(); A_Two(); } action blocks work, where every call has parentheses
// and ends with a semicolon.
import { Expr, parseArgs, parseCallArgs, parseExpr } from "./expr";
import { PREFIXED_FLAGS } from "./flag-prefixes";
import { DefsError, isDigitName, Token, TokenStream, tokenize } from "./lexer";

export interface ActionCall
{
	name: string;
	/** In parameter order once compiled; null where a named argument skipped a parameter (its default applies). */
	args: (Expr | null)[];
	/** The names given to args[i] as written (ZScript's "pitch: 16"); compiling puts them in place and clears this. */
	names?: (string | null)[];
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
		/** Read so UZDoom files load. Not used: a first frame's actions always run on spawn here. */
		noDelay: boolean;
		canRaise: boolean;
		offset: [Expr, Expr] | null;
		light: string | null;
		actions: ActionCall[];
		line: number;
	}
	| { type: "loop" | "wait" | "stop" | "fail"; line: number }
	| { type: "goto"; scope: string | null; label: string; offset: number; line: number };

export interface FunctionParam
{
	/** As written (int, double, bool, string, statelabel...). int and bool convert what's passed. */
	type: string;
	name: string;
	/** The default value; parameters after one with a default need one too. */
	fallback: Expr | null;
	line: number;
}

export interface FunctionDef
{
	name: string;
	params: FunctionParam[];
	body: ActionCall[];
	line: number;
}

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
	/** "Actor X" (DECORATE) or "class X" (ZScript). */
	syntax: "decorate" | "zscript";
	name: string;
	parent: string | null;
	replaces: string | null;
	properties: PropertyDef[];
	flags: FlagDef[];
	states: StateItem[];
	functions: FunctionDef[];
	file: string;
	line: number;
}

export type DecorateItem = { type: "include"; path: string; line: number; file: string } | { type: "class"; def: ClassDef };

/** Kind keywords used as headers ("Weapon X"). Not valid; the error gives the equivalent class header. */
const OLD_HEADERS = new Set(["weapon", "ammo", "armor", "health", "powerup", "inventory", "playerpawn"]);

const CONTROL_WORDS = new Set(["loop", "wait", "stop", "fail", "goto"]);
/** ZScript words that can come before a function's return type. All our functions behave as virtual ones. */
const FUNCTION_MODIFIERS = new Set(["action", "virtual", "override", "private", "protected", "final"]);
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

		const word = token.kind === "ident" ? token.text.toLowerCase() : "";
		if (word === "actor" || word === "class")
		{
			items.push({ type: "class", def: parseClass(stream) });
			continue;
		}
		if (OLD_HEADERS.has(word) && stream.peek(1).kind === "ident")
		{
			const name = stream.peek(1).text;
			const parent = stream.isPunct(":", 2) ? stream.peek(3).text : token.text;
			stream.fail(`'${token.text} ${name}' isn't a class header; write 'class ${name} : ${parent}' (or DECORATE's 'Actor ${name} : ${parent}')`);
		}

		stream.fail(`expected a class ('class X : Parent', or DECORATE's 'Actor X : Parent') but found '${token.text}'`);
	}

	return items;
}

function parseClass(stream: TokenStream): ClassDef
{
	const kindToken = stream.next();
	const syntax = kindToken.text.toLowerCase() === "class" ? "zscript" : "decorate";
	const name = stream.expectIdent("a class name").text;
	let parent: string | null = null;
	let replaces: string | null = null;

	if (stream.acceptPunct(":"))
		parent = stream.expectIdent("a parent class name").text;
	// In UZDoom a class with no parent is an Object (Actor's base, by way of Thinker), not an
	// actor. Everything here is an actor, so the parent has to be one.
	else if (syntax === "zscript")
		stream.fail(`'class ${name}' with no parent would be an Object, not an actor; write 'class ${name} : Actor', ': Weapon', ...`);
	if (stream.acceptWord("replaces"))
		replaces = stream.expectIdent("the name of the class to replace").text;
	// UZDoom allows an editor number after the header; we have no editor numbers, so skip it.
	if (stream.peek().kind === "number")
		stream.next();
	stream.acceptWord("native");

	const def: ClassDef = {
		syntax,
		name,
		parent,
		replaces,
		properties: [],
		flags: [],
		states: [],
		functions: [],
		file: kindToken.file,
		line: kindToken.line,
	};

	stream.expectPunct("{");
	parseClassBody(stream, def, false);

	// Named arguments are ZScript's too; found here so the state parser needn't know which class it's in.
	if (syntax === "decorate")
	{
		for (const item of def.states)
		{
			if (item.type === "frames" && item.actions.some((call) => call.names))
				throw new DefsError(`named arguments are ZScript's; make it 'class ${name} : ${parent ?? "Actor"}', or pass them in order`, def.file, item.line);
		}
	}
	return def;
}

/** inDefault: inside a ZScript class's Default { }, where only properties and flags go. */
function parseClassBody(stream: TokenStream, def: ClassDef, inDefault: boolean): void
{
	const zscript = def.syntax === "zscript";
	const asClass = `make it 'class ${def.name} : ${def.parent ?? "Actor"}'`;
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail(`'${def.name}' is missing its closing '}'`);

		if (stream.isPunct(";"))
		{
			if (!zscript)
				straySemicolon(stream);
			stream.next();
			continue;
		}

		if (stream.isPunct("+") || stream.isPunct("-"))
		{
			if (zscript && !inDefault)
				stream.fail(`in a class, flags go in Default { }`);
			const sign = stream.next();
			const flag = parseDottedName(stream);
			const owner = PREFIXED_FLAGS.get(flag.toLowerCase());
			if (zscript && owner)
				stream.fail(`in a class, write this flag out in full: '${sign.text}${owner.toUpperCase()}.${flag.toUpperCase()}' (an Actor takes '${sign.text}${flag.toUpperCase()}')`, sign);
			def.flags.push({ name: flag, on: sign.text === "+", line: sign.line });
			continue;
		}

		if (stream.isWord("states") && (stream.isPunct("{", 1) || stream.isPunct("(", 1)))
		{
			if (inDefault)
				stream.fail("States go after Default { }, not in it");
			stream.next();
			if (stream.isPunct("("))
			{
				if (!zscript)
					stream.fail(`States(...) is ZScript's; ${asClass}, or write just States`);
				stream.next();
				stream.expectIdent("Actor, Weapon, Item or Overlay");
				stream.expectPunct(")");
			}
			stream.expectPunct("{");
			parseStates(stream, def.states, zscript);
			continue;
		}

		if (stream.isWord("default") && stream.isPunct("{", 1))
		{
			if (!zscript)
				stream.fail(`Default { } is ZScript's; in an Actor, properties go straight in its body (or ${asClass})`);
			if (inDefault)
				stream.fail("Default { } inside Default { }");
			stream.next();
			stream.next();
			parseClassBody(stream, def, true);
			continue;
		}

		if (isFunctionStart(stream))
		{
			if (!zscript)
				stream.fail(`action functions are ZScript's; ${asClass}`);
			if (inDefault)
				stream.fail("functions go after Default { }, not in it");
			def.functions.push(parseFunction(stream));
			continue;
		}

		if (stream.peek().kind === "ident")
		{
			if (zscript && !inDefault)
				stream.fail(`in a class, properties go in Default { } ('${stream.peek().text}')`);
			def.properties.push(parseProperty(stream, zscript));
			continue;
		}

		stream.fail(`unexpected '${stream.peek().text}' in '${def.name}'`);
	}
}

// "action void A_Name(" or "void A_Name(": a modifier, or a type and a name followed by "(".
// Properties never look like that: "Weapon.Slot Primary", "Tag \"BP3\"".
function isFunctionStart(stream: TokenStream): boolean
{
	const first = stream.peek();
	if (first.kind !== "ident")
		return false;
	if (FUNCTION_MODIFIERS.has(first.text.toLowerCase()))
		return true;
	const name = stream.peek(1);
	return name.kind === "ident" && name.line === first.line && stream.isPunct("(", 2);
}

function parseFunction(stream: TokenStream): FunctionDef
{
	const start = stream.peek();
	while (FUNCTION_MODIFIERS.has(stream.peek().text.toLowerCase()) && stream.peek().kind === "ident")
		stream.next();
	const returns = stream.expectIdent("a return type (void)");
	if (returns.text.toLowerCase() !== "void")
		stream.fail(`functions can only be void; '${returns.text}' return values aren't supported`, returns);
	const name = stream.expectIdent("a function name").text;

	const params: FunctionParam[] = [];
	stream.expectPunct("(");
	if (stream.isWord("void") && stream.isPunct(")", 1))
		stream.next();
	while (!stream.acceptPunct(")"))
	{
		if (params.length > 0)
			stream.expectPunct(",");
		const typeToken = stream.expectIdent("a parameter type");
		let type = typeToken.text.toLowerCase();
		// class<Actor>
		if (stream.acceptPunct("<"))
		{
			type += `<${stream.expectIdent("a class name").text}>`;
			stream.expectPunct(">");
		}
		const paramName = stream.expectIdent("a parameter name");
		if (params.some((p) => p.name.toLowerCase() === paramName.text.toLowerCase()))
			stream.fail(`'${name}' has two parameters called '${paramName.text}'`, paramName);
		let fallback: Expr | null = null;
		if (stream.acceptPunct("="))
			fallback = parseExpr(stream);
		else if (params.some((p) => p.fallback))
			stream.fail(`'${paramName.text}' needs a default value, since the parameters before it have one`, paramName);
		params.push({ type, name: paramName.text, fallback, line: paramName.line });
	}

	if (!stream.isPunct("{"))
		stream.fail(`'${name}' needs a body: { A_One(); A_Two(); }`);
	return { name, params, body: parseActionBlock(stream), line: start.line };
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

/** zscript: in a class's Default { }, where the line has to end with a semicolon. */
function parseProperty(stream: TokenStream, zscript: boolean): PropertyDef
{
	const first = stream.peek();
	const name = parseDottedName(stream);
	const values: Expr[] = [];

	// Values run to the end of the line, separated by commas or just spaces (Scale 1.0 1.0 1.0).
	while (stream.onSameLine() && !stream.isPunct("}") && !stream.isPunct(";"))
	{
		values.push(parseExpr(stream));
		stream.acceptPunct(",");
	}
	// An Actor's ';' is left for the class body to reject.
	if (zscript)
		endOfLine(stream, `in a class, property lines end with ';' ('${name} ...;')`);
	return { name, values, line: first.line };
}

/** UZDoom's DECORATE only takes ';' inside { }: elsewhere it's "Unexpected ';'". */
function straySemicolon(stream: TokenStream): never
{
	stream.fail("an Actor (DECORATE) doesn't take ';' outside { }; remove it (a class's lines end with ';')");
}

/** The ';' a class's line has to end with, on the same line. */
function endOfLine(stream: TokenStream, message: string): void
{
	const last = stream.previous();
	if (!stream.isPunct(";") || stream.peek().line !== last.line)
		stream.fail(message, last);
	stream.next();
}

/** zscript: a class's states, where lines end with semicolons and calls have parentheses. */
function parseStates(stream: TokenStream, items: StateItem[], zscript: boolean): void
{
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail("States block is missing its closing '}'");

		if (stream.isPunct(";"))
		{
			if (!zscript)
				straySemicolon(stream);
			stream.next();
			continue;
		}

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
			const control = parseControl(stream);
			if (zscript)
			{
				const word = control.type === "goto" ? "Goto" : control.type[0]!.toUpperCase() + control.type.slice(1);
				endOfLine(stream, `in a class, '${word}' ends with ';'`);
			}
			items.push(control);
			continue;
		}

		items.push(parseFrames(stream, zscript));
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

function parseFrames(stream: TokenStream, zscript: boolean): StateItem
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

	let block = false;
	if (stream.onSameLine())
	{
		if (stream.isPunct("{"))
		{
			item.actions = parseActionBlock(stream);
			block = true;
		}
		else if (stream.peek().kind === "ident")
			item.actions = [parseActionCall(stream, zscript ? "class" : "actor")];
		else if (!stream.isPunct(";") && !stream.isPunct("}"))
			stream.fail(`unexpected '${stream.peek().text}' after '${sprite} ${frames}'`);
	}

	// A { } block ends the line by itself, as in ZScript. An Actor's ';' is left for the states
	// block to reject.
	if (zscript && !block)
		endOfLine(stream, `in a class, frame lines end with ';' ('${sprite} ${frames} ...;')`);
	else if (zscript)
		stream.acceptPunct(";");
	return item;
}

/**
 * Where a call is written: "actor", a frame line in an Actor, where a call with no arguments is
 * bare (A_ReFire); "class", a frame line in a class, and "block", inside { }, where every call has
 * parentheses (A_ReFire()).
 */
type CallPlace = "actor" | "class" | "block";

function parseActionCall(stream: TokenStream, place: CallPlace): ActionCall
{
	const nameToken = stream.expectIdent("an action function");
	const name = nameToken.text;
	const line = nameToken.line;
	const lower = name.toLowerCase();
	if (lower === "if" || lower === "return" || lower === "let" || lower === "for" || lower === "while")
		stream.fail(`'${name}' is ZScript; action blocks only take plain calls like { A_One(); A_Two(); }`, nameToken);
	if (!stream.isPunct("("))
	{
		if (place === "class")
			stream.fail(`in a class, calls have parentheses: '${name}();'`, nameToken);
		if (place === "block")
			stream.fail(`inside { }, calls have parentheses: '${name}();'`, nameToken);
		return { name, args: [], line };
	}
	if (place === "actor" && stream.isPunct(")", 1))
		stream.fail(`in an Actor, a call with no arguments is written without parentheses: '${name}' (or inside { }: '{ ${name}(); }')`, nameToken);
	const { args, names } = parseCallArgs(stream);
	return names.some((n) => n !== null) ? { name, args, names, line } : { name, args, line };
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
		const call = parseActionCall(stream, "block");
		if (!stream.acceptPunct(";"))
			stream.fail(`inside { }, each call ends with ';': '${call.name}(...);'`, stream.previous());
		calls.push(call);
	}
	return calls;
}

export { DefsError };
