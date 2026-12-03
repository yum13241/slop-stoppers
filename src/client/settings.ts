// The player's settings, saved in the browser (the menu's Settings screen edits them). URL flags
// still work and win for that visit without being saved: ?name=, ?scale=, ?aa=1, ?rawmouse=0,
// ?volume=, ?blood=. The HUD's aspect, the room key and the last primary are kept where they
// always were (hud.ts, net.ts, loadout-menu.ts).
import { BLOOD_COLORS, BloodColor } from "./effects";
import type { Hand } from "./viewmodel";

export interface Settings
{
	name: string;
	/** A multiple of the default mouse speed. */
	sensitivity: number;
	/** 0 to 1. */
	volume: number;
	/** Rendering resolution as a share of the window's; lower is faster on weak GPUs. */
	renderScale: number;
	/** Off by default: it made Firefox stutter at 1080p on a UHD 630. Takes a reload. */
	antialias: boolean;
	/** The browser's raw mouse input (no OS acceleration), where it has it. */
	rawMouse: boolean;
	blood: BloodColor;
	hand: Hand;
	/** The movement style (a player class name), or null for MAPINFO's default. */
	movement: string | null;
}

export const RENDER_SCALES = [0.5, 0.75, 1] as const;
export const HANDS: readonly Hand[] = ["center", "right", "left"];
/** The server cuts names to this length (MAX_NAME in server.ts). */
export const MAX_NAME_LENGTH = 20;

const STORAGE_KEY = "slopstoppers.settings";

export const DEFAULT_SETTINGS: Settings = {
	name: "Player",
	sensitivity: 1,
	volume: 0.5,
	renderScale: 1,
	antialias: false,
	rawMouse: true,
	blood: "red",
	hand: "center",
	movement: null,
};

/** Keeps only values that make sense, falling back to the defaults for the rest. */
function clean(raw: Partial<Record<keyof Settings, unknown>>): Settings
{
	const number = (value: unknown, lo: number, hi: number, fallback: number) =>
		typeof value === "number" && Number.isFinite(value) ? Math.min(hi, Math.max(lo, value)) : fallback;
	const name = typeof raw.name === "string" ? raw.name.trim().slice(0, MAX_NAME_LENGTH) : "";
	return {
		name: name || DEFAULT_SETTINGS.name,
		sensitivity: number(raw.sensitivity, 0.1, 10, DEFAULT_SETTINGS.sensitivity),
		volume: number(raw.volume, 0, 1, DEFAULT_SETTINGS.volume),
		renderScale: number(raw.renderScale, 0.25, 1, DEFAULT_SETTINGS.renderScale),
		antialias: typeof raw.antialias === "boolean" ? raw.antialias : DEFAULT_SETTINGS.antialias,
		rawMouse: typeof raw.rawMouse === "boolean" ? raw.rawMouse : DEFAULT_SETTINGS.rawMouse,
		blood: typeof raw.blood === "string" && raw.blood in BLOOD_COLORS ? raw.blood as BloodColor : DEFAULT_SETTINGS.blood,
		hand: HANDS.includes(raw.hand as Hand) ? raw.hand as Hand : DEFAULT_SETTINGS.hand,
		movement: typeof raw.movement === "string" && raw.movement ? raw.movement : null,
	};
}

/** What's saved, without the URL's say. */
export function savedSettings(): Settings
{
	try
	{
		return clean(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"));
	}
	catch
	{
		return { ...DEFAULT_SETTINGS };
	}
}

/** Saves these settings (after cleaning them up) and returns what was saved. */
export function saveSettings(settings: Settings): Settings
{
	const cleaned = clean(settings);
	try
	{
		localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
	}
	catch
	{
		// No storage (a private window): they still count until the page closes.
	}
	return cleaned;
}

/** The saved settings with this visit's URL flags on top. */
export function currentSettings(params: URLSearchParams): Settings
{
	const settings = savedSettings();
	const raw: Partial<Record<keyof Settings, unknown>> = { ...settings };
	if (params.has("name"))
		raw.name = params.get("name");
	if (params.has("scale"))
		raw.renderScale = Number(params.get("scale"));
	if (params.has("aa"))
		raw.antialias = params.get("aa") === "1";
	if (params.has("rawmouse"))
		raw.rawMouse = params.get("rawmouse") !== "0";
	if (params.has("volume"))
		raw.volume = Number(params.get("volume"));
	if (params.has("blood"))
		raw.blood = params.get("blood");
	return clean(raw);
}
