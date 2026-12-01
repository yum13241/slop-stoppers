// Argument and property expressions: literals, flag names, arithmetic, and calls like random(1, 3).
// DECORATE never needed more than this, and keeping it small keeps balancing files readable.
import { TokenStream } from "./lexer";

export type Expr =
	| { kind: "number"; value: number }
	| { kind: "string"; value: string }
	| { kind: "name"; name: string }
	| { kind: "unary"; op: string; operand: Expr }
	| { kind: "binary"; op: string; left: Expr; right: Expr }
	| { kind: "call"; name: string; args: Expr[] };

export type Value = number | string | boolean;

// Lower index binds looser.
const BINARY_LEVELS = [["||"], ["&&"], ["|"], ["^"], ["&"], ["==", "!="], ["<", ">", "<=", ">="], ["<<", ">>"], ["+", "-"], ["*", "/", "%"]];

export function parseExpr(stream: TokenStream, level = 0): Expr
{
	if (level >= BINARY_LEVELS.length)
		return parseUnary(stream);

	let left = parseExpr(stream, level + 1);
	for (;;)
	{
		const token = stream.peek();
		// Expressions never continue onto the next line; a "+" there is a flag like +NOALERT.
		if (token.kind !== "punct" || !BINARY_LEVELS[level]!.includes(token.text) || token.line !== stream.previous().line)
			return left;
		stream.next();
		left = { kind: "binary", op: token.text, left, right: parseExpr(stream, level + 1) };
	}
}

function parseUnary(stream: TokenStream): Expr
{
	if (stream.isPunct("-") || stream.isPunct("!") || stream.isPunct("~") || stream.isPunct("+"))
	{
		const op = stream.next().text;
		const operand = parseUnary(stream);
		if (op === "-" && operand.kind === "number")
			return { kind: "number", value: -operand.value };
		return op === "+" ? operand : { kind: "unary", op, operand };
	}
	return parsePrimary(stream);
}

function parsePrimary(stream: TokenStream): Expr
{
	const token = stream.next();
	switch (token.kind)
	{
		case "number":
			return { kind: "number", value: token.value };
		case "string":
			return { kind: "string", value: token.text };
		case "ident":
		{
			const lower = token.text.toLowerCase();
			if (lower === "true" || lower === "false")
				return { kind: "number", value: lower === "true" ? 1 : 0 };
			// ZScript's invoker.GetClipAmount() (as RRWM writes it) is our GetClipAmount(): there's
			// only one object an expression can ask, the weapon.
			if ((lower === "invoker" || lower === "self") && stream.isPunct(".") && stream.peek(1).kind === "ident")
			{
				stream.next();
				return parsePrimary(stream);
			}
			if (stream.isPunct("("))
				return { kind: "call", name: token.text, args: parseArgs(stream) };
			return { kind: "name", name: token.text };
		}
		case "punct":
			if (token.text === "(")
			{
				const inner = parseExpr(stream);
				stream.expectPunct(")");
				return inner;
			}
			break;
	}
	stream.fail(`expected a value but found '${token.text || "end of file"}'`, token);
}

/**
 * An action's arguments, "(a, b, name: c)": ZScript's named arguments are allowed here (the
 * compiler puts them in place, see compile.ts). names[i] is the name given to args[i], if any.
 */
export function parseCallArgs(stream: TokenStream): { args: Expr[]; names: (string | null)[] }
{
	stream.expectPunct("(");
	const args: Expr[] = [];
	const names: (string | null)[] = [];
	if (stream.acceptPunct(")"))
		return { args, names };
	do
	{
		let name: string | null = null;
		if (stream.peek().kind === "ident" && stream.isPunct(":", 1))
		{
			name = stream.next().text;
			stream.next();
		}
		names.push(name);
		args.push(parseExpr(stream));
	}
	while (stream.acceptPunct(","));
	stream.expectPunct(")");
	return { args, names };
}

/** Parses "(a, b, c)". The opening paren must be next. */
export function parseArgs(stream: TokenStream): Expr[]
{
	stream.expectPunct("(");
	const args: Expr[] = [];
	if (stream.acceptPunct(")"))
		return args;
	do
	{
		// Named arguments (lifetime: 5) only work in actions, where the compiler knows the parameters.
		if (stream.peek().kind === "ident" && stream.isPunct(":", 1))
			stream.fail("named arguments only work in action calls, not inside an expression");
		args.push(parseExpr(stream));
	}
	while (stream.acceptPunct(","));
	stream.expectPunct(")");
	return args;
}

export interface EvalContext
{
	/** Flag constants like WRF_NOFIRE, and anything else the runtime exposes by name. */
	constant(name: string): Value | undefined;
	/** Built-in functions like random(); rng comes from the sim so results replay identically. */
	call(name: string, args: Value[]): Value | undefined;
}

export function evaluate(expr: Expr, context: EvalContext): Value
{
	switch (expr.kind)
	{
		case "number":
		case "string":
			return expr.value;
		case "name":
		{
			const value = context.constant(expr.name);
			if (value === undefined)
				throw new Error(`unknown name '${expr.name}'`);
			return value;
		}
		case "unary":
		{
			const operand = evaluate(expr.operand, context);
			if (expr.op === "-")
				return -Number(operand);
			if (expr.op === "!")
				return !operand;
			return ~Number(operand);
		}
		case "binary":
			return binary(expr.op, evaluate(expr.left, context), evaluate(expr.right, context));
		case "call":
		{
			const result = context.call(expr.name, expr.args.map((a) => evaluate(a, context)));
			if (result === undefined)
				throw new Error(`unknown function '${expr.name}'`);
			return result;
		}
	}
}

function binary(op: string, a: Value, b: Value): Value
{
	const x = Number(a), y = Number(b);
	switch (op)
	{
		case "+": return typeof a === "string" || typeof b === "string" ? `${a}${b}` : x + y;
		case "-": return x - y;
		case "*": return x * y;
		case "/": return y === 0 ? 0 : x / y;
		case "%": return y === 0 ? 0 : x % y;
		case "|": return x | y;
		case "&": return x & y;
		case "^": return x ^ y;
		case "<<": return x << y;
		case ">>": return x >> y;
		case "||": return Boolean(a) || Boolean(b);
		case "&&": return Boolean(a) && Boolean(b);
		case "==": return a === b;
		case "!=": return a !== b;
		case "<": return x < y;
		case ">": return x > y;
		case "<=": return x <= y;
		case ">=": return x >= y;
	}
	throw new Error(`unknown operator '${op}'`);
}

/** Folds expressions that don't depend on the sim, so a typo'd flag name errors at load time. */
export function isConstant(expr: Expr): boolean
{
	switch (expr.kind)
	{
		case "number":
		case "string":
		case "name":
			return true;
		case "unary":
			return isConstant(expr.operand);
		case "binary":
			return isConstant(expr.left) && isConstant(expr.right);
		case "call":
			return false;
	}
}
