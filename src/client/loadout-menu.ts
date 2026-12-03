// The loadout menu, shown while you're dead: one card per primary your player class offers, with its
// pickup model (when MODELDEF has one), its Tag and the number key that picks it. Your pick is
// saved in the browser and sent to the room, and applies from your next life. OK spawns you; so
// does fire or jump once the mouse is grabbed.
import { ClassInfo } from "../shared/defs/compile";

const STORAGE_KEY = "slopstoppers.primary";

/** The primary picked last time, in this browser. */
export function savedPrimary(): string | null
{
	try
	{
		return localStorage.getItem(STORAGE_KEY);
	}
	catch
	{
		return null;
	}
}

export const tagOf = (info: ClassInfo): string => String(info.properties.get("tag")?.[0] ?? info.name);

export class LoadoutMenu
{
	/** Called with a class name when a card is picked. */
	onPick: (className: string) => void = () => {};
	/** Called when OK is clicked. */
	onSpawn: () => void = () => {};
	private readonly root: HTMLDivElement;
	private readonly cards: HTMLDivElement;
	private readonly always: HTMLDivElement;
	private readonly status: HTMLDivElement;
	private readonly ok: HTMLButtonElement;
	private chosen: string | null = savedPrimary();
	private shown = false;
	private key = "";

	constructor()
	{
		this.root = document.body.appendChild(document.createElement("div"));
		this.root.id = "loadout";
		this.root.hidden = true;
		this.root.appendChild(document.createElement("div")).className = "title";
		this.root.firstElementChild!.textContent = "Primary";
		this.cards = this.root.appendChild(document.createElement("div"));
		this.cards.className = "cards";
		this.always = this.root.appendChild(document.createElement("div"));
		this.always.className = "always";
		this.ok = this.root.appendChild(document.createElement("button"));
		this.ok.type = "button";
		this.ok.className = "ok";
		this.ok.textContent = "OK";
		this.ok.addEventListener("click", () => this.onSpawn());
		this.status = this.root.appendChild(document.createElement("div"));
		this.status.className = "status";
	}

	/** The pick to send: what was picked last, if anything. */
	get pick(): string | null
	{
		return this.chosen;
	}

	/**
	 * Shows the menu with these guns (or hides it, with none). keys: the number key for each gun;
	 * always: the guns every life comes with, listed under the cards; ready: whether OK can spawn
	 * you yet. Only rebuilt when the guns change.
	 */
	show(offered: readonly ClassInfo[], keys: ReadonlyMap<string, number>, always: readonly ClassInfo[], previews: ReadonlyMap<string, string>, status: string, ready: boolean): void
	{
		const key = JSON.stringify([offered.map((info) => info.name), [...keys], always.map((info) => info.name), [...previews.keys()]]);
		if (key !== this.key)
		{
			this.key = key;
			this.cards.replaceChildren(...offered.map((info) =>
			{
				const card = document.createElement("button");
				card.type = "button";
				card.className = "card";
				card.dataset.weapon = info.name;
				const preview = previews.get(info.name.toLowerCase());
				if (preview)
				{
					const image = card.appendChild(document.createElement("img"));
					image.src = preview;
					image.alt = "";
				}
				// The number key goes beside the name, clear of the picture.
				const label = card.appendChild(document.createElement("span"));
				label.className = "label";
				const number = keys.get(info.name.toLowerCase());
				if (number !== undefined)
				{
					label.appendChild(document.createElement("span")).className = "key";
					label.lastElementChild!.textContent = String(number);
				}
				label.append(tagOf(info));
				card.addEventListener("click", () => this.choose(info.name));
				return card;
			}));
			this.always.textContent = always.length > 0 ? `and always: ${always.map(tagOf).join(", ")}` : "";
		}
		const chosen = this.chosenAmong(offered);
		for (const card of this.cards.children as HTMLCollectionOf<HTMLElement>)
			card.classList.toggle("chosen", card.dataset.weapon === chosen);
		this.status.textContent = status;
		this.ok.disabled = !ready;
		this.shown = offered.length > 0;
		this.root.hidden = !this.shown;
	}

	hide(): void
	{
		this.shown = false;
		this.root.hidden = true;
	}

	get visible(): boolean
	{
		return this.shown;
	}

	/** Picks a gun: saved, highlighted, and passed to onPick. */
	choose(className: string): void
	{
		this.chosen = className;
		try
		{
			localStorage.setItem(STORAGE_KEY, className);
		}
		catch
		{
			// Private windows can refuse storage; the pick still counts for this visit.
		}
		for (const card of this.cards.children as HTMLCollectionOf<HTMLElement>)
			card.classList.toggle("chosen", card.dataset.weapon === className);
		this.onPick(className);
	}

	/** The gun that's highlighted: the pick, or the first gun if the pick isn't offered (as the server does). */
	chosenAmong(offered: readonly ClassInfo[]): string | null
	{
		const wanted = this.chosen?.toLowerCase();
		return (offered.find((info) => info.name.toLowerCase() === wanted) ?? offered[0])?.name ?? null;
	}
}
