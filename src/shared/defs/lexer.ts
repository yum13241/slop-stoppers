// Shared tokenizer for the DECORATE-like and MODELDEF-like formats.
// Tokens remember which line they're on because both formats are partly line-based
// (an action belongs to a frame only if it's on the same line, like UZDoom).

export type TokenKind = "ident" | "number" | "string" | "punct" | "directive" | "eof";

export interface Token
{
	kind: TokenKind;
	text: string;
	value: number;
	line: number;
	column: number;
	file: string;
}

export class DefsError extends Error
{
	constructor(message: string, readonly file: string, readonly line: number, readonly column = 0)
	{
		super(`${file}:${line}${column ? `:${column}` : ""}: ${message}`);
		this.name = "DefsError";
	}
}

const PUNCT_PAIRS = ["::", "||", "&&", "==", "!=", "<=", ">=", "<<", ">>"];

export function tokenize(source: string, file: string): Token[]
{
	const tokens: Token[] = [];
	let i = 0;
	let line = 1;
	let lineStart = 0;

	const push = (kind: TokenKind, text: string, start: number, value = 0) =>
		tokens.push({ kind, text, value, line, column: start - lineStart + 1, file });

	while (i < source.length)
	{
		const ch = source[i]!;

		if (ch === "\n")
		{
			line++;
			i++;
			lineStart = i;
			continue;
		}

		if (ch === " " || ch === "\t" || ch === "\r")
		{
			i++;
			continue;
		}

		if (ch === "/" && source[i + 1] === "/")
		{
			while (i < source.length && source[i] !== "\n")
				i++;
			continue;
		}

		if (ch === "/" && source[i + 1] === "*")
		{
			const startLine = line;
			i += 2;
			while (i < source.length && !(source[i] === "*" && source[i + 1] === "/"))
			{
				if (source[i] === "\n")
				{
					line++;
					lineStart = i + 1;
				}
				i++;
			}
			if (i >= source.length)
				throw new DefsError("unterminated /* comment", file, startLine);
			i += 2;
			continue;
		}

		const start = i;

		if (ch === '"')
		{
			let text = "";
			i++;
			while (i < source.length && source[i] !== '"')
			{
				if (source[i] === "\n")
					throw new DefsError("unterminated string", file, line, start - lineStart + 1);
				if (source[i] === "\\" && i + 1 < source.length)
				{
					const escaped = source[i + 1]!;
					text += escaped === "n" ? "\n" : escaped === "t" ? "\t" : escaped;
					i += 2;
					continue;
				}
				text += source[i];
				i++;
			}
			if (i >= source.length)
				throw new DefsError("unterminated string", file, line, start - lineStart + 1);
			i++;
			push("string", text, start);
			continue;
		}

		// "####" and "#" (keep current sprite/frame) work with or without quotes.
		if (ch === "#")
		{
			if (/[A-Za-z]/.test(source[i + 1] ?? ""))
			{
				i++;
				while (i < source.length && /[A-Za-z_]/.test(source[i]!))
					i++;
				push("directive", source.slice(start, i).toLowerCase(), start);
				continue;
			}
			while (source[i] === "#")
				i++;
			push("ident", source.slice(start, i), start);
			continue;
		}

		if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(source[i + 1] ?? "")))
		{
			if (ch === "0" && (source[i + 1] === "x" || source[i + 1] === "X"))
			{
				i += 2;
				while (/[0-9A-Fa-f]/.test(source[i] ?? ""))
					i++;
			}
			else
			{
				while (/[0-9]/.test(source[i] ?? ""))
					i++;
				if (source[i] === "." && /[0-9]/.test(source[i + 1] ?? ""))
				{
					i++;
					while (/[0-9]/.test(source[i] ?? ""))
						i++;
				}
				else if (source[i] === "." && !/[A-Za-z_]/.test(source[i + 1] ?? ""))
					i++; // "1." is a float in DECORATE
			}

			// Sprite names like 2SHT start with a digit; keep them as one identifier.
			if (/[A-Za-z_]/.test(source[i] ?? "") && !/^0[xX]/.test(source.slice(start, i)))
			{
				while (/[A-Za-z0-9_]/.test(source[i] ?? ""))
					i++;
				push("ident", source.slice(start, i), start);
				continue;
			}

			const text = source.slice(start, i);
			push("number", text, start, Number(text));
			continue;
		}

		if (/[A-Za-z_]/.test(ch))
		{
			while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!))
				i++;
			push("ident", source.slice(start, i), start);
			continue;
		}

		const pair = source.slice(i, i + 2);
		if (PUNCT_PAIRS.includes(pair))
		{
			i += 2;
			push("punct", pair, start);
			continue;
		}

		if ("{}()[]:;,.+-*/%|&^!~<>=?".includes(ch))
		{
			i++;
			push("punct", ch, start);
			continue;
		}

		throw new DefsError(`unexpected character '${ch}'`, file, line, start - lineStart + 1);
	}

	tokens.push({ kind: "eof", text: "", value: 0, line, column: i - lineStart + 1, file });
	return tokens;
}

export class TokenStream
{
	private index = 0;

	constructor(private readonly tokens: Token[])
	{
	}

	get file(): string
	{
		return this.peek().file;
	}

	peek(offset = 0): Token
	{
		return this.tokens[Math.min(this.index + offset, this.tokens.length - 1)]!;
	}

	next(): Token
	{
		const token = this.peek();
		if (token.kind !== "eof")
			this.index++;
		return token;
	}

	/** The token we just consumed, for "is the next thing on the same line" checks. */
	previous(): Token
	{
		return this.tokens[Math.max(this.index - 1, 0)]!;
	}

	atEnd(): boolean
	{
		return this.peek().kind === "eof";
	}

	isPunct(text: string, offset = 0): boolean
	{
		const token = this.peek(offset);
		return token.kind === "punct" && token.text === text;
	}

	isWord(word: string, offset = 0): boolean
	{
		const token = this.peek(offset);
		return token.kind === "ident" && token.text.toLowerCase() === word.toLowerCase();
	}

	onSameLine(): boolean
	{
		return !this.atEnd() && this.peek().line === this.previous().line;
	}

	acceptPunct(text: string): boolean
	{
		if (!this.isPunct(text))
			return false;
		this.index++;
		return true;
	}

	acceptWord(word: string): boolean
	{
		if (!this.isWord(word))
			return false;
		this.index++;
		return true;
	}

	expectPunct(text: string): Token
	{
		if (!this.isPunct(text))
			this.fail(`expected '${text}' but found ${describe(this.peek())}`);
		return this.next();
	}

	expectIdent(what = "a name"): Token
	{
		if (this.peek().kind !== "ident")
			this.fail(`expected ${what} but found ${describe(this.peek())}`);
		return this.next();
	}

	expectString(what = "a string"): Token
	{
		if (this.peek().kind !== "string")
			this.fail(`expected ${what} but found ${describe(this.peek())}`);
		return this.next();
	}

	fail(message: string, token = this.peek()): never
	{
		throw new DefsError(message, token.file, token.line, token.column);
	}
}

export function describe(token: Token): string
{
	switch (token.kind)
	{
		case "eof": return "end of file";
		case "string": return `"${token.text}"`;
		default: return `'${token.text}'`;
	}
}

// DECORATE wants 4-character sprite names, so it never has to read "1911" as one. We have no such
// limit, so a state (or MODELDEF Frame) line may start with a plain number, which can only be a sprite name there.
export function isDigitName(token: Token): boolean
{
	return token.kind === "number" && /^[0-9]+$/.test(token.text);
}
