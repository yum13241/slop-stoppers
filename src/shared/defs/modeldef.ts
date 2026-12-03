// MODELDEF-like mapping from DECORATE sprite+frame to a glTF model and animation clip.
// Like UZDoom, a class may have several Model blocks (say, one for the first-person view and
// one for the pickup), each with its own placement. Our additions: Material colors, clip-based
// Frame lines, FrameIndex lines that hold one keyframe of a clip (a pose, no blending),
// Frame <sprite> <frames> -1 to hide the model and fall back to sprites, and
// Muzzle/MuzzleFlash for where shots come out and what they look like there.
import { DefsError, isDigitName, TokenStream, tokenize } from "./lexer";

export interface FrameBinding
{
	/** Index into ModelDef.models, or -1 for "no model on this frame". */
	modelIndex: number;
	/** Animation clip to play; "" means the bind pose. */
	clip: string;
	/** Where the clip starts when the frame begins and the clip isn't already playing. */
	startTic: number;
	/** FrameIndex: hold this keyframe of the clip for the whole frame instead of playing it. */
	pose: number | null;
	/**
	 * FrameIndex ... Blend: get to the pose over the frame's tics, through the clip, from wherever
	 * the clip was (its start if it wasn't showing).
	 */
	blend: boolean;
	speed: number;
	line: number;
}

export interface ModelDef
{
	className: string;
	path: string;
	models: Map<number, string>;
	scale: [number, number, number];
	offset: [number, number, number];
	/** Placement when the gun is centered (Doom/Quake style); falls back to offset. */
	centerOffset: [number, number, number] | null;
	angleOffset: number;
	pitchOffset: number;
	rollOffset: number;
	/**
	 * Muzzle lines: one per barrel, in the model's own coordinates (meters, before Scale). Empty
	 * means one muzzle, found from the model (the middle of its front-most vertices).
	 */
	muzzles: [number, number, number][];
	/** MuzzleFlash "file" size: an image (relative to the game folder) drawn at each barrel that fires. */
	muzzleFlash: { file: string; size: number } | null;
	/** Material name -> 0xRRGGBB, so guns from different packs share one palette. */
	materials: Map<string, number>;
	/** "SPRITE:F" -> binding. Sprite names keep their case-insensitive uppercase form. */
	frames: Map<string, FrameBinding>;
	flags: Set<string>;
	file: string;
	line: number;
}

export function frameKey(sprite: string, frame: string): string
{
	return `${sprite.toUpperCase()}:${frame.toUpperCase()}`;
}

export interface ModelDefFile
{
	models: ModelDef[];
	/** Top-level Material lines: a palette every model uses unless its own block overrides a name. */
	materials: Map<string, number>;
}

export function parseModelDef(source: string, file: string): ModelDefFile
{
	const stream = new TokenStream(tokenize(source, file));
	const defs: ModelDef[] = [];
	const materials = new Map<string, number>();

	while (!stream.atEnd())
	{
		if (stream.acceptWord("material"))
		{
			const name = stream.expectString("a material name").text;
			stream.acceptWord("color");
			materials.set(name, parseColor(stream));
			continue;
		}

		if (!stream.isWord("model"))
			stream.fail(`expected 'Model <ClassName> {' or 'Material "name" Color "RRGGBB"' but found '${stream.peek().text}'`);
		const start = stream.next();
		const def: ModelDef = {
			className: stream.expectIdent("a class name").text,
			path: "",
			models: new Map(),
			scale: [1, 1, 1],
			offset: [0, 0, 0],
			centerOffset: null,
			angleOffset: 0,
			pitchOffset: 0,
			rollOffset: 0,
			muzzles: [],
			muzzleFlash: null,
			materials: new Map(),
			frames: new Map(),
			flags: new Set(),
			file,
			line: start.line,
		};
		stream.expectPunct("{");
		parseBody(stream, def);
		defs.push(def);
	}

	return { models: defs, materials };
}

function number(stream: TokenStream, what: string): number
{
	const negative = stream.acceptPunct("-");
	const token = stream.next();
	if (token.kind !== "number")
		stream.fail(`expected ${what} but found '${token.text}'`, token);
	return negative ? -token.value : token.value;
}

function vector(stream: TokenStream, what: string): [number, number, number]
{
	const x = number(stream, what);
	stream.acceptPunct(",");
	const y = number(stream, what);
	stream.acceptPunct(",");
	const z = number(stream, what);
	return [x, y, z];
}

function parseColor(stream: TokenStream): number
{
	const token = stream.next();
	const text = token.kind === "string" || token.kind === "ident" ? token.text : token.kind === "number" ? token.text : "";
	const hex = text.replace(/^#/, "").replace(/\s+/g, "");
	if (!/^[0-9A-Fa-f]{6}$/.test(hex))
		stream.fail(`expected a color like "B5703A" but found '${token.text}'`, token);
	return parseInt(hex, 16);
}

function parseBody(stream: TokenStream, def: ModelDef): void
{
	while (!stream.acceptPunct("}"))
	{
		if (stream.atEnd())
			stream.fail(`Model ${def.className} is missing its closing '}'`);

		const keyword = stream.expectIdent("a MODELDEF keyword");
		switch (keyword.text.toLowerCase())
		{
			case "path":
				def.path = stream.expectString("a folder").text.replace(/\/+$/, "");
				break;

			case "model":
			{
				const index = number(stream, "a model index");
				def.models.set(index, stream.expectString("a model file").text);
				break;
			}

			case "skin":
			case "surfaceskin":
				// glTF carries its own textures; accept the line so UZDoom-style files still load.
				while (stream.onSameLine())
					stream.next();
				break;

			case "scale":
				def.scale = vector(stream, "a scale");
				break;

			case "offset":
				def.offset = vector(stream, "an offset");
				break;

			case "centeroffset":
				def.centerOffset = vector(stream, "an offset");
				break;

			case "zoffset":
				def.offset[2] = number(stream, "an offset");
				break;

			case "angleoffset":
				def.angleOffset = number(stream, "an angle");
				break;

			case "pitchoffset":
				def.pitchOffset = number(stream, "an angle");
				break;

			case "rolloffset":
				def.rollOffset = number(stream, "an angle");
				break;

			case "material":
			{
				const name = stream.expectString("a material name").text;
				stream.acceptWord("color");
				def.materials.set(name, parseColor(stream));
				break;
			}

			case "muzzle":
				def.muzzles.push(vector(stream, "a muzzle position"));
				break;

			case "muzzleflash":
				def.muzzleFlash = { file: stream.expectString("an image file").text, size: number(stream, "a size in meters") };
				break;

			case "frame":
			case "frameindex":
				parseFrame(stream, def, keyword.text.toLowerCase() === "frameindex");
				break;

			default:
				// UZDoom flags (INHERITACTORPITCH etc.) are bare words on their own.
				if (/^[A-Z_]+$/.test(keyword.text))
				{
					def.flags.add(keyword.text);
					break;
				}
				stream.fail(`unknown MODELDEF keyword '${keyword.text}'`, keyword);
		}
	}
}

function parseFrame(stream: TokenStream, def: ModelDef, byIndex: boolean): void
{
	const line = stream.previous().line;
	const spriteToken = stream.next();
	if (spriteToken.kind !== "ident" && spriteToken.kind !== "string" && !isDigitName(spriteToken))
		stream.fail(`expected a sprite name but found '${spriteToken.text}'`, spriteToken);
	const framesToken = stream.next();
	if (framesToken.kind !== "ident" && framesToken.kind !== "string")
		stream.fail(`expected frame letters but found '${framesToken.text}'`, framesToken);
	const frames = framesToken.text.toUpperCase();
	if (!/^[A-Z\[\]\\]+$/.test(frames))
		stream.fail(`'${frames}' isn't valid frame letters`, framesToken);

	const modelIndex = number(stream, "a model index");
	if (modelIndex !== -1 && !def.models.has(modelIndex))
		stream.fail(`model index ${modelIndex} has no 'Model ${modelIndex} "file"' line above it`, spriteToken);

	let clip = "";
	let startTic = 0;
	let speed = 1;
	let pose: number | null = null;
	let blend = false;

	if (modelIndex !== -1)
	{
		if (byIndex)
		{
			// FrameIndex <sprite> <frames> <model> "clip" <keyframe>: that keyframe of the clip, held.
			// UZDoom's form without a clip has no glTF meaning; the frame shows the bind pose.
			if (stream.peek().kind === "string")
			{
				clip = stream.next().text;
				pose = number(stream, "a keyframe number");
				if (pose < 0 || !Number.isInteger(pose))
					stream.fail(`a keyframe number is a whole number from 0, not ${pose}`, spriteToken);
				blend = stream.onSameLine() && stream.acceptWord("blend");
			}
			else
				number(stream, "a frame index");
		}
		else
		{
			clip = stream.expectString("an animation clip name (\"\" for none)").text;
			if (stream.onSameLine() && (stream.peek().kind === "number" || stream.isPunct("-")))
				startTic = number(stream, "a starting tic");
		}
		if (stream.onSameLine() && stream.acceptWord("speed"))
			speed = number(stream, "a speed multiplier");
	}

	for (const frame of frames)
	{
		const key = frameKey(spriteToken.text, frame);
		if (def.frames.has(key))
			throw new DefsError(`${spriteToken.text} ${frame} is already mapped in this Model block`, def.file, line);
		def.frames.set(key, { modelIndex, clip, startTic, speed, pose, blend, line });
	}
}

/** Several Model blocks can cover the same class; this finds the one mapping a given frame. */
export function findBinding(defs: readonly ModelDef[], className: string, sprite: string, frame: string): { def: ModelDef; binding: FrameBinding } | null
{
	const key = frameKey(sprite, frame);
	const lower = className.toLowerCase();
	for (const def of defs)
	{
		if (def.className.toLowerCase() !== lower)
			continue;
		const binding = def.frames.get(key);
		if (binding)
			return { def, binding };
	}
	return null;
}
