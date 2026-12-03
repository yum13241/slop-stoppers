// The play HUD: health and armor bottom left, the gun and its ammo bottom right, the kill feed top
// right, other messages top left (as in Doom), and the scoreboard while Tab is held.
//
// Everything is placed inside a box of the chosen aspect ratio, the widest one that fits the window,
// centered: on a 16:9 screen, 4:3 puts the HUD where a 4:3 screen's edges would be. Nothing is
// stretched; "full" uses the whole window, and a window narrower than the box uses its full width.
// Sizes follow the window's height (designed at 1080 pixels), so the HUD looks the same at any
// resolution.

const STORAGE_KEY = "slopstoppers.hudAspect";
export const HUD_ASPECTS = ["full", "21:9", "16:9", "16:10", "4:3", "5:4"] as const;
/** At 1080 pixels high the HUD is drawn at its design size; it scales with the height from there. */
const DESIGN_HEIGHT = 1080;
const MIN_SCALE = 0.55;
const MAX_SCALE = 2;
const MAX_FEED = 5;
const MAX_MESSAGES = 4;

export interface KillLine
{
	killer: string;
	victim: string;
	/** The gun's Tag; null when nothing did it (the kill command). */
	weapon: string | null;
	/** Whether you're the killer or the victim, which is highlighted. */
	mine: boolean;
}

export interface Vitals
{
	health: number;
	maxHealth: number;
	armor: number;
}

export interface AmmoView
{
	/** The gun's Tag, and the one being switched to. */
	weapon: string;
	pending: string | null;
	/** Rounds in the clip and how many it holds; null for guns without a clip. */
	clip: { loaded: number; capacity: number } | null;
	/** Rounds in reserve, or null for a gun with no ammo type. */
	reserve: number | null;
	reloading: boolean;
}

export interface ScoreRow
{
	name: string;
	frags: number;
	deaths: number;
	you: boolean;
	lagging: boolean;
}

/** The aspect setting: saved in the browser; ?hudaspect=4:3 (and so on) changes it. */
export function hudAspect(params: URLSearchParams): string
{
	const asked = params.get("hudaspect");
	if (asked !== null && parseAspect(asked) !== undefined)
	{
		try
		{
			localStorage.setItem(STORAGE_KEY, asked);
		}
		catch
		{
			// No storage (a private window): it still counts for this visit.
		}
		return asked;
	}
	try
	{
		const saved = localStorage.getItem(STORAGE_KEY);
		if (saved !== null && parseAspect(saved) !== undefined)
			return saved;
	}
	catch
	{
		// As above.
	}
	return "full";
}

/** Saves the aspect setting (one of HUD_ASPECTS, or any "w:h"). */
export function saveHudAspect(aspect: string): void
{
	try
	{
		localStorage.setItem(STORAGE_KEY, aspect);
	}
	catch
	{
		// No storage: it still counts for this visit.
	}
}

/** Width over height, null for the whole window, undefined if it isn't a setting. */
function parseAspect(text: string): number | null | undefined
{
	if (text === "full")
		return null;
	const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(text);
	if (!match)
		return undefined;
	const ratio = Number(match[1]) / Number(match[2]);
	return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined;
}

const element = <K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, className: string): HTMLElementTagNameMap[K] =>
{
	const created = parent.appendChild(document.createElement(tag));
	created.className = className;
	return created;
};

export class Hud
{
	private readonly root: HTMLDivElement;
	private readonly frame: HTMLDivElement;
	private readonly vitals: HTMLDivElement;
	private readonly health: HTMLSpanElement;
	private readonly armor: HTMLSpanElement;
	private readonly ammoPanel: HTMLDivElement;
	private readonly weaponName: HTMLDivElement;
	private readonly loaded: HTMLSpanElement;
	private readonly reserve: HTMLSpanElement;
	private readonly feed: HTMLDivElement;
	private readonly messages: HTMLDivElement;
	private readonly scores: HTMLDivElement;
	private readonly feedLines: { line: KillLine; until: number }[] = [];
	private readonly messageLines: { text: string; until: number }[] = [];
	private ratio: number | null = null;
	/** A line under the scoreboard: a hosted game's join link, or why players can't join. */
	scoreNote = "";
	/** What was last drawn, so the DOM is only touched when something changed. */
	private drawn = new Map<string, string>();

	constructor(aspect: string)
	{
		this.root = document.body.appendChild(document.createElement("div"));
		this.root.id = "playhud";
		this.frame = element(this.root, "div", "frame");

		this.vitals = element(this.frame, "div", "vitals");
		const healthBox = element(this.vitals, "div", "stat");
		element(healthBox, "span", "label").textContent = "Health";
		this.health = element(healthBox, "span", "value");
		const armorBox = element(this.vitals, "div", "stat");
		element(armorBox, "span", "label").textContent = "Armor";
		this.armor = element(armorBox, "span", "value");

		this.ammoPanel = element(this.frame, "div", "ammo");
		this.weaponName = element(this.ammoPanel, "div", "label");
		const count = element(this.ammoPanel, "div", "count");
		this.loaded = element(count, "span", "value");
		this.reserve = element(count, "span", "reserve");

		this.feed = element(this.frame, "div", "feed");
		this.messages = element(this.frame, "div", "messages");
		this.scores = element(this.frame, "div", "scores");

		this.setAspect(aspect);
		addEventListener("resize", () => this.layout());
	}

	setAspect(aspect: string): void
	{
		this.ratio = parseAspect(aspect) ?? null;
		this.layout();
	}

	/** Fits the frame to the aspect box and sets the scale. */
	private layout(): void
	{
		const width = innerWidth;
		const height = innerHeight;
		const boxWidth = this.ratio === null ? width : Math.min(width, height * this.ratio);
		this.frame.style.left = `${(width - boxWidth) / 2}px`;
		this.frame.style.width = `${boxWidth}px`;
		const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, height / DESIGN_HEIGHT));
		this.root.style.setProperty("--hud-scale", String(scale));
	}

	kill(line: KillLine, until: number): void
	{
		this.feedLines.push({ line, until });
		while (this.feedLines.length > MAX_FEED)
			this.feedLines.shift();
	}

	message(text: string, until: number): void
	{
		this.messageLines.push({ text, until });
		while (this.messageLines.length > MAX_MESSAGES)
			this.messageLines.shift();
	}

	/**
	 * One frame. vitals: null hides health and armor (dead, or not spawned yet); ammo: null hides
	 * the gun panel; scores: null hides the scoreboard.
	 */
	update(now: number, vitals: Vitals | null, ammo: AmmoView | null, scores: ScoreRow[] | null): void
	{
		this.vitals.hidden = vitals === null;
		if (vitals)
		{
			this.set(this.health, "health", String(Math.max(0, vitals.health)));
			this.health.classList.toggle("low", vitals.health <= vitals.maxHealth / 4);
			this.health.classList.toggle("over", vitals.health > vitals.maxHealth);
			this.set(this.armor, "armor", String(vitals.armor));
			this.armor.classList.toggle("none", vitals.armor <= 0);
		}

		this.ammoPanel.hidden = ammo === null;
		if (ammo)
		{
			this.set(this.weaponName, "weapon", ammo.pending ? `${ammo.weapon} > ${ammo.pending}` : ammo.weapon);
			if (ammo.clip)
			{
				this.set(this.loaded, "loaded", String(ammo.clip.loaded));
				this.loaded.classList.toggle("low", ammo.clip.loaded <= Math.floor(ammo.clip.capacity / 4));
				this.set(this.reserve, "reserve", ammo.reloading ? "reloading" : ammo.reserve === null ? "" : `/ ${ammo.reserve}`);
			}
			else
			{
				this.set(this.loaded, "loaded", ammo.reserve === null ? "" : String(ammo.reserve));
				this.loaded.classList.toggle("low", ammo.reserve !== null && ammo.reserve <= 0);
				this.set(this.reserve, "reserve", "");
			}
		}

		while (this.feedLines.length > 0 && this.feedLines[0]!.until < now)
			this.feedLines.shift();
		while (this.messageLines.length > 0 && this.messageLines[0]!.until < now)
			this.messageLines.shift();
		const feedKey = JSON.stringify(this.feedLines.map((entry) => entry.line));
		if (this.drawn.get("feed") !== feedKey)
		{
			this.drawn.set("feed", feedKey);
			this.feed.replaceChildren(...this.feedLines.map(({ line }) =>
			{
				const row = document.createElement("div");
				row.className = line.mine ? "line mine" : "line";
				if (line.weapon === null)
					row.textContent = `${line.victim} suicides`;
				else
				{
					element(row, "span", "name").textContent = line.killer;
					element(row, "span", "weapon").textContent = line.weapon;
					element(row, "span", "name").textContent = line.victim;
				}
				return row;
			}));
		}
		const messageKey = JSON.stringify(this.messageLines.map((entry) => entry.text));
		if (this.drawn.get("messages") !== messageKey)
		{
			this.drawn.set("messages", messageKey);
			this.messages.replaceChildren(...this.messageLines.map(({ text }) =>
			{
				const row = document.createElement("div");
				row.textContent = text;
				return row;
			}));
		}

		this.scores.hidden = scores === null;
		const scoreKey = JSON.stringify([scores, this.scoreNote]);
		if (scores && this.drawn.get("scores") !== scoreKey)
		{
			this.drawn.set("scores", scoreKey);
			const table = document.createElement("table");
			const head = element(element(table, "thead", ""), "tr", "");
			for (const title of ["Name", "Frags", "Deaths"])
				element(head, "th", "").textContent = title;
			const body = element(table, "tbody", "");
			for (const row of scores)
			{
				const tr = element(body, "tr", row.you ? "you" : "");
				element(tr, "td", "name").textContent = row.lagging ? `${row.name} (lagging)` : row.name;
				element(tr, "td", "").textContent = String(row.frags);
				element(tr, "td", "").textContent = String(row.deaths);
			}
			this.scores.replaceChildren(table);
			if (this.scoreNote)
			{
				const note = element(this.scores, "p", "note");
				note.textContent = this.scoreNote;
			}
		}
	}

	private set(target: HTMLElement, key: string, text: string): void
	{
		if (this.drawn.get(key) === text)
			return;
		this.drawn.set(key, text);
		target.textContent = text;
	}
}
