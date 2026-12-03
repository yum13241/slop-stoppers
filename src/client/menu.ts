// The menus: the start screen (over the offline range, when the page is opened without a game to
// go to), its Host, Room and Join screens, Settings, and the pause menu shown whenever the mouse is
// let go during a game. Starting a game goes to its URL (?host=, ?join=, ?room=, ?map=), so links
// and the menus always agree, and a reload keeps you where you were.
import { RoomRules } from "../shared/net/protocol";
import { ROOM_CODE } from "../shared/net/signal";
import { BLOOD_COLORS, BloodColor } from "./effects";
import { HUD_ASPECTS } from "./hud";
import { savedRoomKey, saveRoomKey } from "./net";
import { randomCode } from "./p2p";
import { HANDS, MAX_NAME_LENGTH, RENDER_SCALES, saveSettings, Settings } from "./settings";
import type { Hand } from "./viewmodel";

export interface MenuContext
{
	/** Maps from MAPINFO, in its order. */
	maps: { lump: string; title: string }[];
	/** The map playing now. */
	currentMap: string;
	/** The name the game now playing was joined with. */
	playingAs: string;
	/** Movement styles (player classes): class name and what to call it. */
	movementStyles: { name: string; label: string }[];
	/** The HUD's aspect setting now. */
	hudAspect: string;
	/** When hosting: the join link and whether players can use it right now (and if not, why). */
	hosting: () => { link: string; code: string; status: string; good: boolean } | null;
}

type Screen = "start" | "host" | "room" | "join" | "settings" | "pause";

/** Settings that take effect at once; the game applies them. */
export type SettingsListener = (settings: Settings) => void;

const BLOOD_LABELS: Record<BloodColor, string> = { red: "Red", purple: "Purple" };
const HAND_LABELS: Record<Hand, string> = { center: "Center", right: "Right", left: "Left" };

export class Menu
{
	/** The pause menu's Resume (and a click outside it): grab the mouse again. */
	onResume: () => void = () => {};
	onSettings: SettingsListener = () => {};
	onHudAspect: (aspect: string) => void = () => {};
	private readonly root: HTMLDivElement;
	private readonly panel: HTMLDivElement;
	private screen: Screen | null = null;
	/** Where Back goes from Settings. */
	private settingsFrom: Screen = "start";

	/** settings: the game's current settings, read each time so changes made in game (M, H, B) show. */
	constructor(private readonly context: MenuContext, private readonly settings: () => Settings)
	{
		this.root = document.body.appendChild(document.createElement("div"));
		this.root.id = "menu";
		this.root.hidden = true;
		this.panel = this.root.appendChild(document.createElement("div"));
		this.panel.className = "panel";
		// A click beside the pause menu goes back to the game, like clicking the game itself would.
		this.root.addEventListener("mousedown", (e) =>
		{
			if (e.target === this.root && this.screen === "pause")
				this.onResume();
		});
	}

	get visible(): boolean
	{
		return this.screen !== null;
	}

	/** Whether the start screen (or one reached from it) is up, rather than the pause menu. */
	get starting(): boolean
	{
		return this.screen !== null && this.screen !== "pause" && !(this.screen === "settings" && this.settingsFrom === "pause");
	}

	show(screen: Screen): void
	{
		this.screen = screen;
		this.root.hidden = false;
		this.root.classList.toggle("start", this.starting);
		this.panel.replaceChildren();
		switch (screen)
		{
			case "start":
				this.start();
				break;
			case "host":
				this.rulesScreen("host");
				break;
			case "room":
				this.rulesScreen("room");
				break;
			case "join":
				this.join();
				break;
			case "settings":
				this.settingsScreen();
				break;
			case "pause":
				this.pause();
				break;
		}
		// Typing goes straight into the first box.
		this.panel.querySelector<HTMLInputElement>("input[type=text]")?.focus();
	}

	hide(): void
	{
		this.screen = null;
		this.root.hidden = true;
		// A box left focused would keep taking the keys meant for the game.
		if (document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))
			document.activeElement.blur();
	}

	/** Redraws the pause menu (the hosting status changes while it's up). */
	refresh(): void
	{
		if (this.screen === "pause")
			this.show("pause");
	}

	private start(): void
	{
		this.heading("Slop Stoppers", "title");
		this.nameField();
		const offline = this.row();
		const map = this.mapSelect(offline);
		this.button(offline, "Play offline", () =>
		{
			if (map.value.toLowerCase() === this.context.currentMap.toLowerCase() && this.settings().name === this.context.playingAs)
			{
				// Already playing it as this name: just go, mouse grabbed (a click is allowed to).
				this.hide();
				this.onResume();
			}
			else
			{
				// Another map, or a new name: start fresh, since you joined under the old one.
				go({ map: map.value });
			}
		}, "primary");
		const online = this.row();
		this.button(online, "Host a game", () => this.show("host"));
		this.button(online, "Join a game", () => this.show("join"));
		this.button(online, "Cloudflare room", () => this.show("room"));
		const rest = this.row();
		this.button(rest, "Settings", () => this.openSettings("start"));
		const check = rest.appendChild(document.createElement("a"));
		check.href = "/?hostcheck";
		check.textContent = "Can this computer host?";
	}

	/** Host and Room: a map and the room's rules, then go. */
	private rulesScreen(kind: "host" | "room"): void
	{
		this.heading(kind === "host" ? "Host a game" : "Cloudflare room");
		this.text(kind === "host"
			? "The game runs in this browser and players connect straight to you, so keep this tab open while they play. "
				+ "They see your IP address and you see theirs, as with any direct connection."
			: "The game runs on the server. Opening a room (being the first one in) needs the room key, set in Settings; "
				+ "joining a room that's already open only needs its code. The rules below only count for whoever opens it.");
		this.nameField();
		const codeRow = this.row();
		const code = this.input(codeRow, kind === "host" ? "Code (optional)" : "Room code", kind === "room" ? randomCode() : "");
		code.maxLength = 12;
		const mapRow = this.row();
		mapRow.appendChild(document.createTextNode("Map "));
		const map = this.mapSelect(mapRow);
		const dummies = this.checkbox("Practice dummies", false);
		const suicide = this.checkbox("Kill command (K) works", false);
		const selectEmpty = this.checkbox("Weapons with no ammo can be selected", false);
		const autoSwitch = this.checkbox("Switch weapons when one runs dry, as in Doom", false);
		const error = this.text("", "error");
		if (kind === "room" && !savedRoomKey())
			this.text("No room key saved in this browser, so you can only join rooms that are already open.", "note");
		const actions = this.row();
		this.button(actions, kind === "host" ? "Start hosting" : "Open or join", () =>
		{
			const value = code.value.trim().toUpperCase();
			if ((kind === "room" || value) && !ROOM_CODE.test(value))
			{
				error.textContent = "Codes are 4 to 12 letters or digits.";
				return;
			}
			const rules: Partial<Record<keyof RoomRules, boolean>> = { dummies: dummies.checked, suicide: suicide.checked, selectEmpty: selectEmpty.checked, autoSwitch: autoSwitch.checked };
			go({
				[kind]: value || true,
				map: map.value,
				dummies: rules.dummies, suicide: rules.suicide, selectempty: rules.selectEmpty, autoswitch: rules.autoSwitch,
			});
		}, "primary");
		this.button(actions, "Back", () => this.show("start"));
	}

	private join(): void
	{
		this.heading("Join a game");
		this.text("Type the code the host gave you, or just open the link they sent.");
		this.nameField();
		const row = this.row();
		const code = this.input(row, "Code", "");
		code.maxLength = 12;
		const error = this.text("", "error");
		const submit = () =>
		{
			const value = code.value.trim().toUpperCase();
			if (!ROOM_CODE.test(value))
			{
				error.textContent = "Codes are 4 to 12 letters or digits.";
				return;
			}
			go({ join: value });
		};
		code.addEventListener("keydown", (e) =>
		{
			if (e.key === "Enter")
				submit();
		});
		const actions = this.row();
		this.button(actions, "Join", submit, "primary");
		this.button(actions, "Back", () => this.show("start"));
	}

	private pause(): void
	{
		this.heading("Paused");
		const hosting = this.context.hosting();
		if (hosting)
		{
			this.text(hosting.good ? `Players join at ${hosting.link} (code ${hosting.code})` : hosting.status, hosting.good ? "" : "error");
			const copyRow = this.row();
			const copied = this.text("", "note");
			this.button(copyRow, "Copy join link", () =>
			{
				void navigator.clipboard?.writeText(hosting.link).then(
					() => { copied.textContent = "Copied."; },
					() => { copied.textContent = "The browser didn't allow copying; select the link above instead."; },
				);
			});
		}
		const actions = this.row();
		this.button(actions, "Resume", () => this.onResume(), "primary");
		this.button(actions, "Settings", () => this.openSettings("pause"));
		this.button(actions, "Leave", () => { location.href = "/"; });
	}

	private openSettings(from: Screen): void
	{
		this.settingsFrom = from;
		this.show("settings");
	}

	private settingsScreen(): void
	{
		this.heading("Settings");
		const change = (patch: Partial<Settings>) =>
		{
			this.onSettings(saveSettings({ ...this.settings(), ...patch }));
		};
		const grid = this.panel.appendChild(document.createElement("div"));
		grid.className = "settings";
		const label = (text: string) =>
		{
			const cell = grid.appendChild(document.createElement("label"));
			cell.textContent = text;
			return grid.appendChild(document.createElement("div"));
		};

		const name = this.input(label("Name"), "Player", this.settings().name);
		name.maxLength = MAX_NAME_LENGTH;
		name.addEventListener("input", () => change({ name: name.value }));
		label("").textContent = "Your name changes the next time you join a game.";

		this.slider(label("Mouse speed"), 0.1, 5, 0.05, this.settings().sensitivity, (v) => `${v.toFixed(2)}x`, (v) => change({ sensitivity: v }));
		this.slider(label("Volume"), 0, 1, 0.05, this.settings().volume, (v) => `${Math.round(v * 100)}%`, (v) => change({ volume: v }));
		this.select(label("Rendering"), RENDER_SCALES.map((scale) => [String(scale), `${scale * 100}% resolution`]), String(this.settings().renderScale),
			(v) => change({ renderScale: Number(v) }));
		this.toggle(label("Antialiasing"), "Smoother edges, slower on weak GPUs (takes a reload)", this.settings().antialias, (v) => change({ antialias: v }));
		this.toggle(label("Raw mouse"), "No mouse acceleration from the system, where the browser allows it", this.settings().rawMouse, (v) => change({ rawMouse: v }));
		this.select(label("HUD shape"), HUD_ASPECTS.map((aspect) => [aspect, aspect === "full" ? "Whole window" : aspect]), this.context.hudAspect,
			(v) => { this.context.hudAspect = v; this.onHudAspect(v); });
		this.select(label("Gun position"), HANDS.map((hand) => [hand, HAND_LABELS[hand]]), this.settings().hand, (v) => change({ hand: v as Hand }));
		this.select(label("Blood"), (Object.keys(BLOOD_COLORS) as BloodColor[]).map((color) => [color, BLOOD_LABELS[color] ?? color]), this.settings().blood,
			(v) => change({ blood: v as BloodColor }));
		if (this.context.movementStyles.length > 1)
		{
			this.select(label("Movement"), this.context.movementStyles.map((style) => [style.name, style.label]),
				this.settings().movement ?? this.context.movementStyles[0]!.name, (v) => change({ movement: v }));
		}

		const keyCell = label("Room key");
		const key = this.input(keyCell, "Only needed to open Cloudflare rooms", savedRoomKey() ?? "");
		key.type = "password";
		key.addEventListener("change", () => saveRoomKey(key.value.trim()));

		const actions = this.row();
		this.button(actions, "Back", () => this.show(this.settingsFrom), "primary");
	}

	// Building blocks.

	private nameField(): void
	{
		const row = this.row();
		row.appendChild(document.createTextNode("Name "));
		const name = this.input(row, "Player", this.settings().name);
		name.maxLength = MAX_NAME_LENGTH;
		// Saved as it's typed: waiting for the box to lose focus misses a click on a button in some browsers.
		name.addEventListener("input", () => this.onSettings(saveSettings({ ...this.settings(), name: name.value })));
	}

	private mapSelect(parent: HTMLElement): HTMLSelectElement
	{
		return this.select(parent, this.context.maps.map((map) => [map.lump, map.title]),
			this.context.maps.find((map) => map.lump.toLowerCase() === this.context.currentMap.toLowerCase())?.lump ?? this.context.maps[0]?.lump ?? "", () => {});
	}

	private heading(text: string, className = ""): void
	{
		const heading = this.panel.appendChild(document.createElement("h1"));
		heading.textContent = text;
		heading.className = className;
	}

	private text(text: string, className = ""): HTMLParagraphElement
	{
		const paragraph = this.panel.appendChild(document.createElement("p"));
		paragraph.textContent = text;
		paragraph.className = className;
		return paragraph;
	}

	private row(): HTMLDivElement
	{
		const row = this.panel.appendChild(document.createElement("div"));
		row.className = "row";
		return row;
	}

	private button(parent: HTMLElement, text: string, onClick: () => void, className = ""): HTMLButtonElement
	{
		const button = parent.appendChild(document.createElement("button"));
		button.type = "button";
		button.textContent = text;
		button.className = className;
		button.addEventListener("click", onClick);
		return button;
	}

	private input(parent: HTMLElement, placeholder: string, value: string): HTMLInputElement
	{
		const input = parent.appendChild(document.createElement("input"));
		input.type = "text";
		input.placeholder = placeholder;
		input.value = value;
		input.spellcheck = false;
		return input;
	}

	private checkbox(text: string, checked: boolean): HTMLInputElement
	{
		const row = this.row();
		const label = row.appendChild(document.createElement("label"));
		const box = label.appendChild(document.createElement("input"));
		box.type = "checkbox";
		box.checked = checked;
		label.appendChild(document.createTextNode(` ${text}`));
		return box;
	}

	private toggle(parent: HTMLElement, text: string, checked: boolean, onChange: (value: boolean) => void): void
	{
		const label = parent.appendChild(document.createElement("label"));
		const box = label.appendChild(document.createElement("input"));
		box.type = "checkbox";
		box.checked = checked;
		label.appendChild(document.createTextNode(` ${text}`));
		box.addEventListener("change", () => onChange(box.checked));
	}

	private select(parent: HTMLElement, options: [string, string][], value: string, onChange: (value: string) => void): HTMLSelectElement
	{
		const select = parent.appendChild(document.createElement("select"));
		for (const [optionValue, text] of options)
		{
			const option = select.appendChild(document.createElement("option"));
			option.value = optionValue;
			option.textContent = text;
		}
		select.value = value;
		select.addEventListener("change", () => onChange(select.value));
		return select;
	}

	private slider(parent: HTMLElement, min: number, max: number, step: number, value: number, format: (value: number) => string, onChange: (value: number) => void): void
	{
		const slider = parent.appendChild(document.createElement("input"));
		slider.type = "range";
		slider.min = String(min);
		slider.max = String(max);
		slider.step = String(step);
		slider.value = String(value);
		const shown = parent.appendChild(document.createElement("span"));
		shown.className = "value";
		shown.textContent = format(value);
		slider.addEventListener("input", () =>
		{
			shown.textContent = format(Number(slider.value));
			onChange(Number(slider.value));
		});
	}
}

/** Goes to a game's URL: true flags are written bare (?dummies), false ones left out. */
function go(params: Record<string, string | boolean | undefined>): void
{
	const query = Object.entries(params)
		.filter(([, value]) => value !== false && value !== undefined && value !== "")
		.map(([key, value]) => (value === true ? encodeURIComponent(key) : `${encodeURIComponent(key)}=${encodeURIComponent(value as string)}`))
		.join("&");
	location.href = `/${query ? `?${query}` : ""}`;
}
