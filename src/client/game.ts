// The game client: ?room=CODE joins a room, anything else plays offline
// against a GameServer running in the page (with the practice dummies), through the same netcode.
//
// Your own movement and gun are predicted: every tic runs your input locally right away and sends
// it to the server, which runs the same step when it arrives. Each snapshot says which input the
// server got to and what your state was then; if that differs from what this client had at that
// input, it loads the server's state and replays the inputs the server hasn't seen yet. Everyone
// else is drawn a few tics in the past, between snapshots (see remotes.ts).
import * as THREE from "three";
import { ClassInfo } from "../shared/defs/compile";
import { Arena, hidesFaces, isHidden, isLiquid, loadMap, RANGE_MATERIALS } from "../shared/game/arena";
import { defaultMap, findMap, GameData, mapPath, startingWeapons } from "../shared/game/gamedata";
import { mapItems } from "../shared/game/items";
import { loadoutPrimaries } from "../shared/game/loadout";
import { PlayerSim, predictionHash, predictionMatches, sanitizeInput } from "../shared/game/player";
import { cycleWeapon as nextWeapon, pickWeapon } from "../shared/game/slots";
import { traceBullets } from "../shared/game/trace";
import { GameEvent, NetInput, PlayerSnapshot, PredictedState, RoomRules, ServerMessage } from "../shared/net/protocol";
import { FullSnapshot, SnapshotReader } from "../shared/net/snapshots";
import { DEFAULT_WALL_SHADE, WallShade } from "../shared/defs/mapinfo";
import { fakeContrast } from "./fake-contrast";
import { Menu } from "./menu";
import { currentSettings, HANDS, saveSettings } from "./settings";
import { ROOM_CODE } from "../shared/net/signal";
import { UNITS_PER_METER } from "../shared/sim/movement";
import { VisibleFace, visibleFaces } from "../shared/world/csg";
import { TICRATE, WeaponEvent, WeaponUser } from "../shared/sim/weapons";
import { SoundPlayer } from "./audio";
import { GameDefs, loadGameDefs, readGameFile } from "./defs-loader";
import { BLOOD_COLORS, BloodColor, Effects } from "./effects";
import { Bob } from "./bob";
import { AmmoView, Hud, hudAspect, saveHudAspect } from "./hud";
import { ItemsView } from "./items";
import { LoadoutMenu, savedPrimary } from "./loadout-menu";
import { ModelLibrary } from "./models";
import { PerfGraph } from "./perf";
import { renderPreviews } from "./previews";
import { Connection, JoinableConnection, joinRoom, LoopbackConnection, RoomJoin, SocketConnection, takeRoomKey } from "./net";
import { HostedConnection, HostSession, randomCode } from "./p2p";
import { NameTags } from "./name-tags";
import { RemotePlayers } from "./remotes";
import { Viewmodel } from "./viewmodel";

const BASE_FOV = 74;
const TIC = 1 / TICRATE;
/**
 * How far behind the newest snapshot everyone else is drawn, in tics, adapts to how unevenly
 * snapshots arrive: at least one (something to interpolate towards), plus enough to cover the
 * jitter so a late snapshot doesn't leave nothing to draw. Steady connections sit near one.
 */
const MIN_INTERPOLATION = 1;
const MAX_INTERPOLATION = 6;
const JITTER_MARGIN = 3;
/**
 * The client's clock runs up to this much faster or slower than real time, to keep a little over
 * one of its inputs waiting at the server (see queueLow): clocks drift, and a buffer that runs dry
 * or backs up makes you stutter on everyone else's screen.
 */
const MAX_CLOCK_ADJUST = 0.04;
/** How many inputs to keep waiting at the server at the emptiest moment, on average. */
const QUEUE_LOW_TARGET = 1.5;
const KILLFEED_SECONDS = 6;
/** Wheel scrolling: events less than this apart are one burst, and this much of it is a notch. */
const WHEEL_QUIET_MS = 200;
const WHEEL_NOTCH = 120;
/** Doom's death view: the eye sinks a unit a tic until it's 6 units off the floor. */
const DEAD_VIEW_HEIGHT = 6 / UNITS_PER_METER;
/** Doom's P_DeathThink: a dead player's view turns toward the killer 5 degrees a tic. */
const DEATH_TURN = 5 * Math.PI / 180;
/** UZDoom's DeathThink: a dead player's pitch levels out 3 degrees a tic (Doom had no pitch). */
const DEATH_LEVEL = 3 * Math.PI / 180;
/** The server's RESPAWN_DELAY: when the HUD starts saying how to respawn. */
const RESPAWN_PROMPT_TICS = 35;

export async function startGame(): Promise<void>
{
	const canvas = document.getElementById("view") as HTMLCanvasElement;
	const hud = document.getElementById("hud")!;
	const labels = document.getElementById("labels")!;
	document.body.appendChild(document.createElement("div")).id = "crosshair";
	const hurtOverlay = document.body.appendChild(document.createElement("div"));
	hurtOverlay.id = "hurt";

	const params = new URLSearchParams(location.search);
	let settings = currentSettings(params);
	// Antialiasing is opt-in: at 1080p it was the difference between smooth and stuttering on a UHD 630
	// in Firefox, and the target machines are weaker than that.
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: settings.antialias, powerPreference: "high-performance" });
	renderer.setPixelRatio(Math.min(devicePixelRatio, 1) * settings.renderScale);
	renderer.autoClear = false;
	renderer.info.autoReset = false;

	const scene = new THREE.Scene();
	scene.background = new THREE.Color(0x9cc3e4);
	scene.fog = new THREE.Fog(0x9cc3e4, 60, 160);
	scene.add(new THREE.HemisphereLight(0xdfefff, 0x5a6048, 1.6));
	const sun = new THREE.DirectionalLight(0xfff2dd, 1.8);
	sun.position.set(30, 50, 20);
	scene.add(sun);

	const camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.05, 300);
	camera.rotation.order = "YXZ";
	// Three ways to play with others: a room on Cloudflare (?room=CODE), hosting in this browser
	// (?host, or ?host=CODE to pick the code), or joining a game someone hosts (?join=CODE).
	takeRoomKey(params);
	const room = params.get("room");
	const join = params.get("join");
	let hostCode = params.has("host") ? (params.get("host") ?? "").toUpperCase() : null;
	if (hostCode !== null && !ROOM_CODE.test(hostCode))
	{
		hostCode = randomCode();
		// Into the address bar, so a reload hosts under the same code.
		params.set("host", hostCode);
		history.replaceState(null, "", `?${params.toString()}`);
	}
	const online = room !== null || join !== null || hostCode !== null;
	const name = settings.name;
	const requestedMap = params.get("map");
	// Only count when you open the room or host (or play offline). Offline you get the dummies to shoot at.
	const requestedRules: RoomRules = {
		selectEmpty: params.has("selectempty"),
		autoSwitch: params.has("autoswitch"),
		dummies: online ? params.has("dummies") : !params.has("nodummies"),
		inputBatch: params.get("inputs") === "1" ? 1 : 2,
		map: requestedMap,
		// The kill command: always offline, and online only if whoever opens the game says so.
		suicide: online ? params.has("suicide") : true,
	};
	const hosting = hostCode !== null ? new HostSession(hostCode, requestedRules) : null;
	const joinWith: JoinableConnection | null = hosting ? hosting.local
		: room !== null ? new SocketConnection(room)
		: join !== null ? new HostedConnection(join)
		: null;
	// A game plays the map whoever opened it asked for, so join first, then load the map it says.
	const [loadedDefs, joining] = await Promise.all([loadGameDefs(), joinWith ? joinRoom(joinWith, { t: "hello", name, rules: requestedRules, primary: savedPrimary() }) : null]);
	let defs = loadedDefs;
	// If the room didn't let us in, there's nothing to play anyway; draw the default map behind the message.
	const roomMap = joining?.welcome?.rules.map ?? defaultMap(defs).lump;
	const arena = joining ? await mapArena(roomMap) : await loadArena(requestedMap, defs);
	// Maps that aren't in MAPINFO (dev maps opened by path) get UZDoom's default contrast.
	buildArena(scene, arena, findMap(defs, arena.name)?.wallShade ?? DEFAULT_WALL_SHADE);

	const library = new ModelLibrary();
	const viewmodel = new Viewmodel(defs, library);
	viewmodel.hand = settings.hand;
	viewmodel.preload(startingWeapons(defs));
	/** The map's items, numbered as the server numbers them. */
	const placeItems = () =>
	{
		const warnings: string[] = [];
		const view = new ItemsView(scene, library, defs, mapItems(arena, defs.classes, warnings));
		for (const warning of warnings)
			console.warn(`${arena.name}.map: ${warning}`);
		return view;
	};
	let itemsView = placeItems();
	// Picking a primary while dead; the room hears about it at once and uses it for your next life.
	const loadout = new LoadoutMenu();
	loadout.onPick = (className) => connection.send({ t: "loadout", primary: className });
	// OK grabs the mouse too (a click is allowed to), so you're ready to play when you appear.
	loadout.onSpawn = () =>
	{
		lockPointer();
		connection.send({ t: "spawn" });
	};
	let previews = new Map<string, string>();
	const makePreviews = () =>
	{
		const guns = new Map(defs.playerClasses.flatMap((player) => loadoutPrimaries(defs, player)).map((info) => [info.name, info]));
		void renderPreviews(renderer, library, defs, [...guns.values()]).then((made) => { previews = made; });
	};
	makePreviews();
	const sounds = new SoundPlayer(settings.volume);
	void sounds.setSounds(defs.sounds);

	const effects = new Effects(scene, arena.world, settings.blood);
	/** Inputs per message, from the room's rules. */
	let inputBatch = 2;
	/** Whether the room lets the kill command (K) work. */
	let suicideAllowed = false;

	// Your player, as predicted. Created by the server's welcome, started by its first snapshot.
	let me: PlayerSim | null = null;
	let myId = -1;
	let started = false;
	let health = 100;
	let armor = 0;
	let myLife = 0;
	let nextSeq = 0;
	/** Sent but not yet acked: replayed after a correction. */
	let unacked: NetInput[] = [];
	/** What this client predicted right after each unacked input. */
	const predicted = new Map<number, PredictedState>();
	let outgoing: NetInput[] = [];
	let corrections = 0;
	/**
	 * Shots that hit a player on your screen, and hits the server confirmed. With lag compensation
	 * working they match; the HUD shows both so a mismatch is easy to spot.
	 */
	/** The last correction's two states, for working out what diverged. */
	let lastMismatch: unknown = null;
	let hitsSeen = 0;
	let hitsConfirmed = 0;
	let ping = 0;
	let status = "connecting";
	/** Snapshot tic minus local clock (in tics), smoothed: turns "now" into the server's tic. */
	let clockOffset: number | null = null;
	/** How unevenly snapshots arrive (tics, smoothed), and the interpolation delay it sets. */
	let jitter = 0;
	let interpolation = MAX_INTERPOLATION / 2;
	let serverQueue = 0;
	let queueLow = 1;
	let clockRate = 1;
	let latestTick = 0;
	let aspectSetting = hudAspect(params);
	const playHud = new Hud(aspectSetting);
	const menu = new Menu({
		maps: defs.mapInfo.maps.map((map) => ({ lump: map.lump, title: map.title })),
		currentMap: arena.name,
		playingAs: name,
		movementStyles: defs.playerClasses.map((info) => ({ name: info.name, label: tagOf(defs.classes, info.name) })),
		hudAspect: aspectSetting,
		hosting: () => hosting && { link: hosting.joinLink, code: hosting.code, status: hosting.status.text, good: hosting.status.good },
	}, () => settings);
	menu.onResume = () =>
	{
		lockPointer();
		copyJoinLink();
	};
	menu.onSettings = (changed) =>
	{
		settings = changed;
		sounds.setVolume(settings.volume);
		renderer.setPixelRatio(Math.min(devicePixelRatio, 1) * settings.renderScale);
		effects.bloodColor = settings.blood;
		viewmodel.hand = settings.hand;
		const style = defs.playerClasses.findIndex((info) => info.name.toLowerCase() === settings.movement?.toLowerCase());
		if (style >= 0)
			moveClass = style;
	};
	menu.onHudAspect = (aspect) =>
	{
		aspectSetting = aspect;
		saveHudAspect(aspect);
		playHud.setAspect(aspect);
	};
	// Opened without a game to go to (no ?host, ?join, ?room or ?map): the start screen, over the
	// offline range.
	if (!online && !params.has("map") && !params.has("play"))
		menu.show("start");

	/** A line in the message area (top left), for a few seconds. */
	const notify = (text: string, seconds = KILLFEED_SECONDS) => playHud.message(text, performance.now() / 1000 + seconds);
	if (hosting)
	{
		const showStatus = () =>
		{
			playHud.scoreNote = hosting.status.good ? `Hosting: players join at ${hosting.joinLink} (code ${hosting.code})` : hosting.status.text;
			notify(hosting.status.good ? `Hosting. Players join at ${hosting.joinLink} (click to copy it; Tab shows it again)` : hosting.status.text, 20);
		};
		hosting.onStatus = () =>
		{
			showStatus();
			menu.refresh();
		};
		showStatus();
	}
	// The developer overlay (network numbers, movement, keys): F3, remembered.
	let devHud = (() =>
	{
		try
		{
			return localStorage.getItem("slopstoppers.devHud") === "1";
		}
		catch
		{
			return false;
		}
	})();
	hud.hidden = !devHud;
	let scoreboard: PlayerSnapshot[] = [];
	let snapshots = new SnapshotReader();
	/** Whether we've seen what the server named us (it numbers names already taken). */
	let nameChecked = false;

	const remotes = new RemotePlayers(scene, library, () => myId);
	const nameTags = new NameTags(arena.world);
	/** One object per remote player, so their sounds use their own channels. */
	const soundSources = new Map<number, object>();
	let connection = joining ? adopt(joining) : connect(defs);
	if (joining?.welcome && requestedMap !== null && requestedMap.toLowerCase() !== roomMap.toLowerCase())
		notify(`This room plays ${findMap(defs, roomMap)?.title ?? roomMap}: ?map only counts for whoever opens a room, and only maps listed in mapinfo.txt`, KILLFEED_SECONDS * 2);

	/** Offline: a game server in this page. */
	function connect(game: GameData): Connection
	{
		const created = new LoopbackConnection(game, arena, requestedRules, Number(params.get("lag") ?? 0));
		created.onMessage = (message) => receive(message);
		created.onClose = (reason) => { status = reason; notify(reason, 60); };
		created.send({ t: "hello", name, rules: requestedRules, primary: loadout.pick });
		return created;
	}

	/** The room joined before the map loaded: take over its socket and act on its welcome. */
	function adopt(joined: RoomJoin): Connection
	{
		const created = joined.connection;
		// Keep holding until the welcome below has been taken in, then hand over in order.
		created.onMessage = (message) => joined.held.push(message);
		created.onClose = (reason) => { status = reason; notify(reason, 60); };
		if (created.closedReason !== null)
		{
			status = created.closedReason;
			notify(created.closedReason, 60);
		}
		const welcome = joined.welcome;
		// After `connection` is set, which the welcome reads.
		queueMicrotask(() =>
		{
			if (welcome)
				receive(welcome);
			for (const message of joined.held.splice(0))
				receive(message);
			created.onMessage = (message) => receive(message);
		});
		return created;
	}

	function receive(message: ServerMessage): void
	{
		switch (message.t)
		{
			case "welcome":
				myId = message.id;
				me = new PlayerSim(defs, message.rules, message.seed);
				inputBatch = message.rules.inputBatch === 1 ? 1 : 2;
				suicideAllowed = message.rules.suicide === true;
				started = false;
				// A new connection's snapshots start from nothing.
				snapshots = new SnapshotReader();
				nameChecked = false;
				status = connection.label;
				break;
			case "snap":
				snapshot(snapshots.read(message));
				break;
			case "pong":
				ping = performance.now() - message.time;
				break;
			case "error":
				status = message.message;
				break;
		}
	}

	function snapshot(snap: FullSnapshot): void
	{
		if (!me)
			return;
		const arrival = performance.now() / 1000 / TIC;
		const offset = snap.tick - arrival;
		// Smoothed, but a big jump (a stall, a tab switch) resets it.
		if (clockOffset === null || Math.abs(offset - clockOffset) > 10)
			clockOffset = offset;
		else
		{
			jitter += (Math.abs(offset - clockOffset) - jitter) * 0.05;
			clockOffset += (offset - clockOffset) * 0.05;
		}
		const wanted = Math.min(MAX_INTERPOLATION, Math.max(MIN_INTERPOLATION, MIN_INTERPOLATION + jitter * JITTER_MARGIN));
		// Eased, so the view never visibly speeds up or slows down.
		interpolation += (wanted - interpolation) * 0.02;
		serverQueue = snap.queued;
		queueLow += (snap.queueLow - queueLow) * 0.05;
		clockRate = 1 + Math.min(MAX_CLOCK_ADJUST, Math.max(-MAX_CLOCK_ADJUST, (QUEUE_LOW_TARGET - queueLow) * 0.02));
		latestTick = snap.tick;
		remotes.push(snap.tick, snap.players);
		scoreboard = snap.players;
		health = snap.health;
		armor = snap.armor;
		itemsView.setTaken(snap.taken);
		for (const event of snap.events)
			gameEvent(event);

		const mine = snap.players.find((p) => p.id === myId);
		if (mine && !nameChecked)
		{
			nameChecked = true;
			if (mine.name !== name)
				notify(`Someone here is already called ${name}, so you're ${mine.name}`, KILLFEED_SECONDS * 2);
		}
		if (!started)
		{
			// The first snapshot always carries your state.
			if (!snap.you)
				return;
			me.load(snap.you);
			started = true;
			if (mine)
				respawned(mine, snap.you.spawnYaw);
			return;
		}

		unacked = unacked.filter((input) => input.seq > snap.ack);
		const guess = predicted.get(snap.ack);
		for (const seq of predicted.keys())
		{
			if (seq <= snap.ack)
				predicted.delete(seq);
		}
		// No state back means the server's matched what we predicted for that input.
		const server = snap.you;
		if (server && (!guess || !predictionMatches(guess, server)))
		{
			// The server disagrees (a hit we couldn't predict, a dropped input, a respawn): take its
			// word and replay what it hasn't seen. Effects of the replay were already shown.
			// Dying, respawning and picking things up are the server's call, not a misprediction;
			// anything else counts.
			if (guess && guess.alive === server.alive && !snap.events.some((event) => event.e === "pickup"))
			{
				corrections++;
				lastMismatch = { ack: snap.ack, predicted: guess, server };
			}
			me.load(server);
			for (const input of unacked)
			{
				me.step(input, arena.world);
				predicted.set(input.seq, me.save());
			}
			me.weapon.entered.length = 0;
			eyeCurrent.copy(eyeOf(me));
		}
		// After the state is loaded, so the camera jumps to the spawn spot instead of sliding there.
		// The server sends your state whenever your life changes, spawn facing included.
		if (mine && mine.life !== myLife)
			respawned(mine, snap.you?.spawnYaw ?? player.yaw);
	}

	/**
	 * Doom's death view: turn toward whoever killed you, 5 degrees a tic, following them as they
	 * move, and level the view out. With nobody to look at, stay put.
	 */
	function faceKiller(sim: PlayerSim): void
	{
		const at = killer === null ? null : remotes.positionOf(killer);
		const step = (from: number, to: number, rate: number) =>
		{
			const delta = Math.atan2(Math.sin(to - from), Math.cos(to - from));
			return Math.abs(delta) <= rate ? to : from + Math.sign(delta) * rate;
		};
		player.pitch = step(player.pitch, 0, DEATH_LEVEL);
		if (!at)
			return;
		const p = sim.mover.position;
		player.yaw = step(player.yaw, Math.atan2(-(at.x - p.x), -(at.z - p.z)), DEATH_TURN);
	}

	function respawned(mine: PlayerSnapshot, spawnYaw: number): void
	{
		myLife = mine.life;
		player.yaw = spawnYaw;
		player.pitch = 0;
		if (me)
			eyePrevious.copy(eyeCurrent.copy(eyeOf(me)));
		bob.reset();
	}

	/** The server tic everyone else is drawn at right now. */
	function renderTick(): number
	{
		if (clockOffset === null)
			return 0;
		// Clamped after the delay, not before: the estimate of "now" is nearly always past the newest
		// snapshot, and clamping that would freeze the view between snapshots and jump at each one.
		return Math.min(latestTick, performance.now() / 1000 / TIC + clockOffset - interpolation);
	}

	function playerName(id: number): string
	{
		return scoreboard.find((p) => p.id === id)?.name ?? `#${id}`;
	}

	function gameEvent(event: GameEvent): void
	{
		const now = performance.now() / 1000;
		switch (event.e)
		{
			case "sound":
			{
				const at = remotes.positionOf(event.p);
				if (!soundSources.has(event.p))
					soundSources.set(event.p, {});
				sounds.play(event.name, { source: soundSources.get(event.p), channel: event.channel, flags: event.flags, volume: event.volume, attenuation: event.attenuation, pitch: event.pitch, position: at?.clone().setY(at.y + 1.5) });
				break;
			}
			case "impacts":
			{
				const from = new THREE.Vector3(...event.from);
				for (let i = 0; i + 2 < event.points.length; i += 3)
					effects.gunshot(new THREE.Vector3(event.points[i], event.points[i + 1], event.points[i + 2]), from, event.damage);
				sounds.play("bullet/impact", { position: new THREE.Vector3(event.points[0], event.points[1], event.points[2]) });
				break;
			}
			case "hit":
			{
				const at = new THREE.Vector3(...event.at);
				effects.blood(at, new THREE.Vector3(...event.from), event.damage);
				sounds.play("bullet/flesh", { position: at });
				remotes.hurt(event.victim);
				if (event.p === myId && event.victim !== myId)
				{
					hitsConfirmed++;
					showDamage(labels, camera, at, event.damage, event.of > 1 ? `${event.pellets}/${event.of}` : null);
				}
				if (event.victim === myId)
					hurtOverlay.style.opacity = String(Math.min(0.6, 0.15 + event.damage / 150));
				break;
			}
			case "pickup":
			{
				const item = itemsView.items[event.item];
				if (!item)
					break;
				const message = item.info.properties.get("inventory.pickupmessage")?.[0];
				notify(message !== undefined ? String(message) : `picked up ${tagOf(defs.classes, item.info.name)}`);
				const sound = item.info.properties.get("inventory.pickupsound")?.[0];
				if (sound !== undefined)
					sounds.play(String(sound));
				break;
			}
			case "kill":
				if (event.victim === myId)
					killer = event.killer === myId ? null : event.killer;
				playHud.kill({
					killer: playerName(event.killer),
					victim: playerName(event.victim),
					weapon: event.weapon === null ? null : tagOf(defs.classes, event.weapon),
					mine: event.killer === myId || event.victim === myId,
				}, now + KILLFEED_SECONDS);
				break;
			case "join":
				notify(`${event.name} joined`);
				break;
			case "leave":
				notify(`${event.name} left`);
				break;
		}
	}

	// Input
	const keys = new Set<string>();
	const buttons = { fire: false, alt: false, zoom: false, reload: false };
	// A click can be shorter than a tic (28 ms); remember it until the sim has seen it once.
	const pressed = { fire: false, alt: false, zoom: false, reload: false };
	const player = { yaw: 0, pitch: 0 };
	// The saved movement style, by class name; MAPINFO's first if it's gone.
	let moveClass = Math.max(0, defs.playerClasses.findIndex((info) => info.name.toLowerCase() === settings.movement?.toLowerCase()));
	let selectRequest: string | undefined;
	let showScores = false;

	addEventListener("keydown", (e) =>
	{
		// Typing in a menu isn't playing.
		if (menu.visible || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)
			return;
		keys.add(e.code);
		// The keys by position, so they're the number row (or pad) on any keyboard layout.
		const digit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code);
		if (digit && me && loadout.visible)
		{
			const offered = me.primaries;
			const slots = me.slots.map((slot) => slot.filter((name) => offered.some((info) => info.name === name)));
			const pick = pickWeapon(slots, Number(digit[1]), loadout.chosenAmong(offered), () => true);
			if (pick)
				loadout.choose(pick);
		}
		else if (digit && me)
		{
			const current = selectRequest ?? (me.weapon.pending ?? me.weapon.ready)?.info.name ?? null;
			const pick = pickWeapon(me.slots, Number(digit[1]), current, (weapon) => me!.weapon.canSelect(weapon));
			if (pick)
				selectWeapon(pick);
		}
		if (e.code === "KeyZ")
			buttons.zoom = pressed.zoom = true;
		if (e.code === "KeyR")
			buttons.reload = pressed.reload = true;
		if (e.code === "KeyK" && !e.repeat && me?.alive)
		{
			if (suicideAllowed)
				connection.send({ t: "kill" });
			else
				notify("This room doesn't allow the kill command (?suicide when opening it)");
		}
		if (e.code === "Tab")
		{
			e.preventDefault();
			showScores = true;
		}
		if (e.code === "F3")
		{
			e.preventDefault();
			devHud = !devHud;
			hud.hidden = !devHud;
			try
			{
				localStorage.setItem("slopstoppers.devHud", devHud ? "1" : "0");
			}
			catch
			{
				// No storage: it still works until the page closes.
			}
		}
		// F5 is "refresh" anyway; offline it restarts the game with the edited weapon files.
		if (e.code === "F5")
		{
			e.preventDefault();
			void reloadDefs();
		}
		// The quick keys change the saved settings too, so the menu and the next visit agree.
		if (e.code === "KeyM" && me)
		{
			moveClass = (moveClass + 1) % me.moveParams.length;
			settings = saveSettings({ ...settings, movement: defs.playerClasses[moveClass]?.name ?? null });
		}
		if (e.code === "KeyB")
		{
			const colors = Object.keys(BLOOD_COLORS) as BloodColor[];
			effects.bloodColor = colors[(colors.indexOf(effects.bloodColor) + 1) % colors.length]!;
			settings = saveSettings({ ...settings, blood: effects.bloodColor });
		}
		if (e.code === "KeyH")
		{
			viewmodel.hand = HANDS[(HANDS.indexOf(viewmodel.hand) + 1) % HANDS.length]!;
			settings = saveSettings({ ...settings, hand: viewmodel.hand });
		}
	});
	addEventListener("keyup", (e) =>
	{
		keys.delete(e.code);
		if (e.code === "KeyZ")
			buttons.zoom = false;
		if (e.code === "KeyR")
			buttons.reload = false;
		if (e.code === "Tab")
			showScores = false;
	});
	/**
	 * Raw mouse input where the browser has it (unadjustedMovement): no OS acceleration, and none
	 * of the occasional bogus jumps some browsers' pointer lock otherwise reports.
	 */
	/** Hosting: the first click puts the join link on the clipboard (browsers only allow it on a click). */
	let linkCopied = false;
	function copyJoinLink(): void
	{
		if (!hosting || linkCopied || !navigator.clipboard)
			return;
		linkCopied = true;
		navigator.clipboard.writeText(hosting.joinLink).then(
			() => notify(`Copied the join link: ${hosting.joinLink}`, 10),
			() => { linkCopied = false; },
		);
	}

	function lockPointer(): void
	{
		if (!settings.rawMouse)
		{
			canvas.requestPointerLock();
			return;
		}
		try
		{
			const pending = canvas.requestPointerLock({ unadjustedMovement: true }) as Promise<void> | undefined;
			pending?.catch(() => canvas.requestPointerLock());
		}
		catch
		{
			canvas.requestPointerLock();
		}
	}

	addEventListener("mousedown", (e) =>
	{
		// A click that grabs the mouse is only that; it shouldn't also fire.
		if (document.pointerLockElement !== canvas)
		{
			if (e.target === canvas)
			{
				lockPointer();
				copyJoinLink();
			}
			return;
		}
		if (e.button === 0)
			buttons.fire = pressed.fire = true;
		if (e.button === 2)
			buttons.alt = pressed.alt = true;
	});
	addEventListener("mouseup", (e) =>
	{
		if (e.button === 0)
			buttons.fire = false;
		if (e.button === 2)
			buttons.alt = false;
	});
	addEventListener("contextmenu", (e) => e.preventDefault());
	// Losing the mouse (Esc, alt-tab) mid-click never delivers the mouseup, so let go of everything.
	document.addEventListener("pointerlockchange", () =>
	{
		if (document.pointerLockElement === canvas)
		{
			menu.hide();
			return;
		}
		// Let go of the mouse in a game: pause menu (unless the start screen is up).
		if (!menu.starting)
			menu.show("pause");
		buttons.fire = buttons.alt = buttons.zoom = buttons.reload = false;
		pressed.fire = pressed.alt = pressed.zoom = pressed.reload = false;
		keys.clear();
	});
	// One weapon per notch. Wheels with high-resolution scrolling (Logitech's, on Linux) send a notch
	// as about 120 units in pieces of 15 over 50-150 ms, so counting events skips weapons. Instead the
	// scrolling in a burst (events less than WHEEL_QUIET_MS apart) is added up: the first piece
	// switches right away, and each further switch needs most of another notch past the last one
	// (a notch can come to anything from about 75 to 165 units). Turning the wheel the other way
	// starts a new burst.
	let wheel = { direction: 0, total: 0, switched: 0, last: -Infinity };
	addEventListener("wheel", (e) =>
	{
		const direction = Math.sign(e.deltaY);
		if (direction === 0)
			return;
		const gap = e.timeStamp - wheel.last;
		wheel.last = e.timeStamp;
		if (gap >= WHEEL_QUIET_MS || direction !== wheel.direction)
			wheel = { direction, total: 0, switched: 0, last: e.timeStamp };
		wheel.total += Math.abs(e.deltaY) * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
		const due = Math.max(1, Math.floor(wheel.total / WHEEL_NOTCH + 0.4));
		if (params.has("perf"))
			console.log(`wheel: ${gap.toFixed(1)} ms after the last, deltaY ${e.deltaY} (mode ${e.deltaMode}), burst total ${wheel.total}, switches ${due - wheel.switched}`);
		for (; wheel.switched < due; wheel.switched++)
			cycleWeapon(direction);
	});
	// Mouse movement is gathered here and turns the view once per frame (look()).
	const mouse = { x: 0, y: 0, events: 0 };
	addEventListener("mousemove", (e) =>
	{
		// The dead don't look around; the view turns toward the killer instead.
		if (document.pointerLockElement !== canvas || (me && !me.alive))
			return;
		mouse.x += e.movementX;
		mouse.y += e.movementY;
		mouse.events++;
	});

	function look(): void
	{
		const { x, y } = mouse;
		mouseThisFrame = Math.hypot(x, y);
		mouseEventsThisFrame = mouse.events;
		mouse.x = mouse.y = mouse.events = 0;
		if (x === 0 && y === 0)
			return;
		const sensitivity = 0.0022 * settings.sensitivity / (me?.weapon.zoomFactor ?? 1);
		player.yaw -= x * sensitivity;
		player.pitch = THREE.MathUtils.clamp(player.pitch - y * sensitivity, -1.5, 1.5);
	}

	/**
	 * Number keys. Like Doom, the key of the gun you're holding does nothing while a switch away
	 * from it is under way: the switch goes ahead. (The wheel can still scroll back to it, which
	 * brings it back up; see cycleWeapon.)
	 */
	function selectWeapon(className: string): void
	{
		if (!me?.weapon.canSelect(className))
			return;
		const switching = selectRequest !== undefined || me.weapon.pending !== null;
		if (switching && className.toLowerCase() === me.weapon.ready?.info.name.toLowerCase())
			return;
		selectRequest = className;
	}

	/** The wheel goes through the slots in order and steps over weapons you can't select (empty ones, unless the room allows it). */
	function cycleWeapon(step: number): void
	{
		if (!me)
			return;
		if (loadout.visible)
		{
			const offered = me.primaries;
			const slots = me.slots.map((slot) => slot.filter((name) => offered.some((info) => info.name === name)));
			const pick = nextWeapon(slots, loadout.chosenAmong(offered), step > 0 ? 1 : -1, () => true);
			if (pick)
				loadout.choose(pick);
			return;
		}
		const current = selectRequest ?? (me.weapon.pending ?? me.weapon.ready)?.info.name ?? null;
		const pick = nextWeapon(me.slots, current, step > 0 ? 1 : -1, (weapon) => me!.weapon.canSelect(weapon));
		if (pick)
			selectRequest = pick;
	}

	async function reloadDefs(): Promise<void>
	{
		if (online)
		{
			// The game's weapons come from whoever runs it; editing local files would only desync you.
			notify("F5 reloads weapon files offline only; online games use the ones they started with");
			return;
		}
		try
		{
			defs = await loadGameDefs();
			library.clear();
			viewmodel.setDefs(defs);
			viewmodel.preload(startingWeapons(defs));
			void sounds.setSounds(defs.sounds);
			itemsView.dispose();
			itemsView = placeItems();
			makePreviews();
			connection.close();
			me = null;
			started = false;
			nextSeq = 0;
			unacked = [];
			outgoing = [];
			predicted.clear();
			connection = connect(defs);
			notify(`reloaded weapon files and models (${defs.warnings.length} warnings)`);
		}
		catch (error)
		{
			notify(`reload failed: ${(error as Error).message}`);
			console.error(error);
		}
	}

	// Scripted control for automated tests and screenshots.
	(window as unknown as Record<string, unknown>).__range = {
		select: (className: string) => selectWeapon(className),
		fire: (on: boolean) => { buttons.fire = on; pressed.fire ||= on; },
		alt: (on: boolean) => { buttons.alt = on; pressed.alt ||= on; },
		zoom: (on: boolean) => { buttons.zoom = on; pressed.zoom ||= on; },
		reload: (on: boolean) => { buttons.reload = on; pressed.reload ||= on; },
		key: (code: string, on: boolean) => { if (on) keys.add(code); else keys.delete(code); },
		look: (yaw: number, pitch: number) => { player.yaw = yaw; player.pitch = pitch; },
		view: () => ({ ...player }),
		hand: (hand: "center" | "right" | "left") => { viewmodel.hand = hand; },
		blood: (color: BloodColor) => { effects.bloodColor = color; },
		effects,
		viewmodel,
		sounds,
		user: () => me?.weapon,
		drawn: (id: number) => ({ tick: remotes.drawnTick, at: remotes.positionOf(id)?.toArray() }),
		net: () => ({ map: arena.name, roomMap, brushes: arena.world.brushes.length, lastMismatch, hitsSeen, hitsConfirmed, dropped: connection instanceof LoopbackConnection ? connection.server.droppedInputs : null, id: myId, started, ping, corrections, health, unacked: unacked.length, players: scoreboard, status, renderTick: renderTick(), latestTick }),
		state: () => ({ weapon: me?.weapon.ready?.info.name, sprite: me?.weapon.psprite.sprite, frame: me?.weapon.psprite.frame, y: me?.weapon.psprite.y, weapons: me ? [...me.weapon.weapons.values()].map((w) => w.info.name) : [] }),
		/** Offline only: the page's own game server. */
		server: () => (connection instanceof LoopbackConnection ? connection.server : null),
		loadout,
	};

	// Positions at the last two tics, so the camera can interpolate between them.
	const eyeCurrent = new THREE.Vector3(0, 1.6, 8);
	const eyePrevious = eyeCurrent.clone();
	const bob = new Bob();
	/** Your player class, for its bob properties. */
	const myClass = () => (me ? defs.playerClasses[me.moveClass] ?? null : null);
	let accumulator = 0;
	let last = performance.now();
	const perf = params.has("perf") ? new PerfGraph(gpuName(renderer), renderer.getContext()) : null;
	let mouseThisFrame = 0;
	let mouseEventsThisFrame = 0;
	let frames = 0, fpsTime = 0, fps = 0;
	let pingTimer = 0;
	/** Eye height while dead (meters above the feet), sinking; null while alive. */
	let deadHeight: number | null = null;
	let deadTics = 0;
	/** Who killed you last, for the death view to turn toward; null for nobody (or yourself). */
	let killer: number | null = null;

	function eyeOf(sim: PlayerSim): THREE.Vector3
	{
		const p = sim.mover.position;
		return new THREE.Vector3(p.x, p.y + (sim.alive ? sim.params.viewHeight : deadHeight ?? sim.params.viewHeight), p.z);
	}

	function simTic(): void
	{
		if (!me || !started)
			return;
		const axis = (plus: string, minus: string) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);
		const input = sanitizeInput({
			seq: nextSeq++,
			forward: axis("KeyW", "KeyS"),
			side: axis("KeyD", "KeyA"),
			jump: keys.has("Space"),
			yaw: player.yaw,
			pitch: player.pitch,
			fire: buttons.fire || pressed.fire,
			alt: buttons.alt || pressed.alt,
			zoom: buttons.zoom || pressed.zoom,
			reload: buttons.reload || pressed.reload,
			select: selectRequest,
			moveClass,
			// What the last frame showed, which is also what this tic's own trace uses.
			viewTick: remotes.drawnTick,
		});
		pressed.fire = pressed.alt = pressed.zoom = pressed.reload = false;
		selectRequest = undefined;

		eyePrevious.copy(eyeCurrent);
		const events = me.step(input, arena.world);
		// Before your first life there's no body to sink with.
		deadHeight = me.alive || myLife === 0 ? null : Math.max(DEAD_VIEW_HEIGHT, (deadHeight ?? me.params.viewHeight) - 1 / UNITS_PER_METER);
		deadTics = me.alive ? 0 : deadTics + 1;
		if (!me.alive)
			faceKiller(me);
		const state = me.save();
		predicted.set(input.seq, state);
		// The server checks its own state against this and only sends ours back if they differ.
		input.hash = predictionHash(state);
		unacked.push(input);
		outgoing.push(input);
		if (outgoing.length >= inputBatch)
		{
			connection.send({ t: "input", inputs: outgoing });
			outgoing = [];
		}
		eyeCurrent.copy(eyeOf(me));
		// Like the server, a tic's shots count as one: one hit per player they hit.
		const hitTargets = new Set<number>();
		for (const event of events)
			weaponEvent(event, me, hitTargets);
		hitsSeen += hitTargets.size;
		viewmodel.afterTic(me.weapon);

		bob.tic(me.mover.horizontalSpeed, me.mover.onGround, me.params.maxSpeed, me.weapon.bob, me.weapon.ready?.info ?? null, myClass());
	}

	/** Your own weapon's events: shown at once, without waiting for the server. */
	function weaponEvent(event: WeaponEvent, sim: PlayerSim, hitTargets: Set<number>): void
	{
		switch (event.type)
		{
			case "flash":
				viewmodel.muzzleFlash(event.rounds);
				break;
			case "sound":
				sounds.play(event.name, { source: sim, channel: event.channel, flags: event.flags, volume: event.volume, attenuation: event.attenuation, pitch: event.pitch });
				break;
			case "hitscan":
			{
				// Wall and floor impacts are drawn right away; hits on players wait for the server.
				const origin = sim.eye();
				const targets = remotes.drawnBoxes(sim.params.radius, sim.params.height);
				const results = traceBullets(origin, sim.yaw, sim.pitch, event.bullets, event.range, arena.world, targets);
				const from = new THREE.Vector3(...origin);
				for (const result of results)
				{
					if (result.target !== null)
						hitTargets.add(result.target);
				}
				let first: THREE.Vector3 | null = null;
				results.forEach((result, i) =>
				{
					if (!result.hitWorld)
						return;
					const end = new THREE.Vector3(...result.end);
					effects.gunshot(end, from, event.bullets[i]!.damage);
					first ??= end;
				});
				if (first)
					sounds.play("bullet/impact", { position: first });
				break;
			}
		}
	}

	// time is the frame's own timestamp (requestAnimationFrame's), not when this happens to run:
	// that varies by a millisecond or two, which would make the interpolated view judder.
	renderer.setAnimationLoop((time) =>
	{
		const workStart = performance.now();
		const now = time;
		const interval = Math.max(0, now - last);
		const dt = Math.min(interval / 1000, 0.25);
		last = now;
		frames++;
		fpsTime += dt;
		if (fpsTime >= 0.5)
		{
			fps = frames / fpsTime;
			frames = 0;
			fpsTime = 0;
		}
		pingTimer += dt;
		if (pingTimer >= 1)
		{
			pingTimer = 0;
			connection.send({ t: "ping", time: now });
		}

		look();
		accumulator += dt * clockRate;
		while (accumulator >= TIC)
		{
			simTic();
			accumulator -= TIC;
		}

		const width = innerWidth, height = innerHeight;
		const pixelWidth = Math.floor(width * renderer.getPixelRatio());
		if (canvas.width !== pixelWidth)
			renderer.setSize(width, height, false);

		const zoom = me?.weapon.zoomFactor ?? 1;
		camera.position.lerpVectors(eyePrevious, eyeCurrent, accumulator / TIC);
		if (me?.alive)
			camera.position.y += bob.view(accumulator / TIC, myClass());
		camera.rotation.set(player.pitch, player.yaw, 0);
		const targetFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV) / 2) / zoom));
		camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 18);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld();
		sounds.updateListener(camera);

		remotes.update(renderTick(), dt, new THREE.Color(effects.bloodHex));
		effects.update(dt);
		itemsView.update(dt);
		const hurt = Number(hurtOverlay.style.opacity || 0);
		if (hurt > 0)
			hurtOverlay.style.opacity = String(Math.max(0, hurt - dt * 1.5));

		renderer.info.reset();
		perf?.timer?.begin();
		renderer.clear();
		renderer.render(scene, camera);
		// After rendering, so the camera's matrices are this frame's.
		nameTags.update(camera, remotes.tagTargets());
		if (me?.alive)
		{
			viewmodel.camera.aspect = width / height;
			viewmodel.camera.updateProjectionMatrix();
			viewmodel.update(me.weapon, accumulator / TIC, dt, bob.weapon(accumulator / TIC, me.weapon.ready?.info ?? null));
			// The gun gets its own depth so it never clips into walls, like every FPS since Quake.
			renderer.clearDepth();
			renderer.render(viewmodel.scene, viewmodel.camera);
		}
		perf?.timer?.end();

		const nowSeconds = now / 1000;
		if (devHud)
		{
			const text = hudText(me);
			if (hud.textContent !== text)
				hud.textContent = text;
		}
		// Like Doom, health (0) and armor stay up while you're dead; there's nothing to show before
		// your first life. The gun goes with you.
		const playing = me !== null && started && me.alive;
		playHud.update(
			nowSeconds,
			me && started && myLife > 0 ? { health: me.alive ? health : 0, maxHealth: me.maxHealth, armor } : null,
			playing ? ammoView(me!.weapon, defs.classes) : null,
			showScores ? [...scoreboard].sort((a, b) => b.frags - a.frags || a.deaths - b.deaths)
				.map((p) => ({ name: p.name, frags: p.frags, deaths: p.deaths, you: p.id === myId, lagging: p.lagging })) : null,
		);
		// Not under a menu: the start screen is for choosing what to play, the pause menu for pausing.
		if (me && started && !me.alive && !menu.visible)
			showLoadout(me);
		else if (loadout.visible)
			loadout.hide();
		perf?.record(interval, performance.now() - workStart, mouseThisFrame, mouseEventsThisFrame, renderer.info.render.triangles);
		mouseThisFrame = mouseEventsThisFrame = 0;
	});

	function showLoadout(sim: PlayerSim): void
	{
		const offered = sim.primaries;
		const keys = new Map<string, number>();
		sim.slots.forEach((slot, number) => slot.forEach((name) => keys.set(name.toLowerCase(), number)));
		const always = (defs.playerClasses[sim.moveClass]?.startItems ?? [])
			.map((item) => defs.classes.get(item.name.toLowerCase()))
			.filter((info): info is ClassInfo => info?.root === "weapon");
		const ready = myLife === 0 || deadTics >= RESPAWN_PROMPT_TICS;
		loadout.show(offered, keys, always, previews, ready ? "or fire or jump" : "", ready);
	}

	/**
	 * The developer overlay (F3): what the play HUD doesn't show. The connection and the clocks,
	 * rendering, the map, your movement and the gun's state machine, then the keys and any warnings.
	 */
	function hudText(sim: PlayerSim | null): string
	{
		const lines = [
			`net     ${status}${room ? `   room ${room}   ping ${ping.toFixed(0)} ms` : ""}   corrections ${corrections}   hits ${hitsConfirmed}/${hitsSeen}`,
			`clock   tick ${latestTick}   others ${Math.round(interpolation * TIC * 1000)} ms back   your buffer ${serverQueue}   clock ${((clockRate - 1) * 100).toFixed(1)}%`,
			`render  ${fps.toFixed(0)} fps   ${renderer.info.render.calls} draw calls   ${(renderer.info.render.triangles / 1000).toFixed(1)}k triangles   scale ${settings.renderScale}   hud ${aspectSetting}`,
			`map     ${arena.name}   ${arena.world.brushes.length} brushes   ${itemsView.items.length} items   ${arena.spawns.length} spawns`,
		];
		if (!sim || !started)
			lines.push("", "waiting for the server...");
		else
		{
			const p = sim.mover.position;
			lines.push(
				`move    ${tagOf(defs.classes, defs.playerClasses[sim.moveClass]?.name ?? null)}   ${Math.round(sim.mover.movedSpeed * UNITS_PER_METER)} ups${sim.mover.onGround ? "" : " (air)"}   at ${(p.x * UNITS_PER_METER).toFixed(0)} ${(-p.z * UNITS_PER_METER).toFixed(0)} ${(p.y * UNITS_PER_METER).toFixed(0)} (map units)   life ${myLife}${sim.alive ? "" : " (dead)"}`,
				`weapon  ${weaponState(sim.weapon)}`,
				`view    hand ${viewmodel.hand}   blood ${effects.bloodColor}   zoom ${sim.weapon.zoomFactor.toFixed(1)}x`,
			);
		}
		lines.push(
			"",
			"WASD move  Space jump  M movement  LMB fire  RMB alt/zoom  Z zoom  R reload  0-9/wheel weapons  K kill",
			"Tab scores  H hand  B blood  F3 this overlay  F5 reload game files (offline)",
		);
		if (defs.warnings.length > 0)
			lines.push("", `${defs.warnings.length} warnings:`, ...defs.warnings.slice(0, 4));
		return lines.join("\n");
	}
}

/** "loaded 1/2   reserve 14" for weapons with a clip (barrels, tube or magazine: "clip" is RRWM's word), else the ammo pool. */
/** The gun panel: the held gun (and the one coming up), its clip and its reserve. */
function ammoView(user: WeaponUser, classes: ReadonlyMap<string, ClassInfo>): AmmoView | null
{
	const held = user.ready;
	if (!held)
		return null;
	const ammoType = user.property("weapon.ammotype");
	const reserve = ammoType ? user.ammo.get(String(ammoType).toLowerCase()) ?? 0 : null;
	return {
		weapon: tagOf(classes, held.info.name),
		pending: user.pending ? tagOf(classes, user.pending.info.name) : null,
		clip: held.clipCapacity > 0 ? { loaded: held.clip, capacity: held.clipCapacity } : null,
		reserve,
		reloading: held.sequence !== "none",
	};
}

/** The gun's state machine for the overlay: class, frame, tics left, position, and the clip's state. */
function weaponState(user: WeaponUser): string
{
	const held = user.ready;
	if (!held)
		return "none";
	const sprite = user.psprite;
	const clip = held.clipCapacity > 0 ? `   clip ${held.clip}/${held.clipCapacity}${held.sequence !== "none" ? ` (${held.sequence})` : ""}` : "";
	return `${held.info.name}${user.pending ? ` -> ${user.pending.info.name}` : ""}   ${sprite.sprite} ${sprite.frame} (${sprite.tics} tics)   y ${sprite.y.toFixed(0)}   refire ${user.refire}${clip}`;
}

/** The in-game name (Tag) of a class, falling back to its name. */
function tagOf(classes: ReadonlyMap<string, ClassInfo>, className: string | null): string
{
	if (!className)
		return "-";
	const info = classes.get(className.toLowerCase());
	return info ? String(info.properties.get("tag")?.[0] ?? info.name) : className;
}

/** The GPU (or software renderer) WebGL is really using, when the browser says. */
function gpuName(renderer: THREE.WebGLRenderer): string
{
	const gl = renderer.getContext();
	const info = gl.getExtension("WEBGL_debug_renderer_info");
	return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}

/**
 * A map from the game folder, by its lump name: the one a room plays, or the default. If it won't
 * load, the game would be on a map this page can't draw, so that's an error.
 */
async function mapArena(map: string): Promise<Arena>
{
	const arena = loadMap(await readGameFile(mapPath(map)), map);
	for (const warning of arena.warnings)
		console.warn(`${mapPath(map)}: ${warning}`);
	return arena;
}

/**
 * The arena to play offline: MAPINFO's first map, or ?map=NAME: public/game/maps/NAME.map (listed in
 * MAPINFO or not), or on the dev server one of the Quake maps in tests/fixtures/quake. On the dev
 * server, ?map=/some/path.map loads any .map it can see.
 */
async function loadArena(map: string | null, game: GameData): Promise<Arena>
{
	const fallback = defaultMap(game).lump;
	if (!map)
		return mapArena(fallback);
	const urls: string[] = [];
	if (map.startsWith("/"))
	{
		if (import.meta.env.DEV)
			urls.push(map);
	}
	else if (/^[\w-]+$/.test(map))
	{
		urls.push(`/game/maps/${map.toLowerCase()}.map`);
		if (import.meta.env.DEV)
			urls.push(`/tests/fixtures/quake/${map.toUpperCase()}.MAP`);
	}
	for (const url of urls)
	{
		const response = await fetch(url);
		// The dev server answers unknown paths with the page itself.
		if (!response.ok || response.headers.get("content-type")?.includes("text/html"))
			continue;
		const arena = loadMap(await response.text(), map);
		for (const warning of arena.warnings)
			console.warn(`${url}: ${warning}`);
		return arena;
	}
	console.warn(`?map=${map}: no such map (tried ${urls.join(", ") || "nothing"}); playing ${fallback}`);
	return mapArena(fallback);
}

const RANGE_COLORS: Record<string, number> = {
	[RANGE_MATERIALS.floor]: 0x7d8f62,
	[RANGE_MATERIALS.light]: 0xb9b1a0,
	[RANGE_MATERIALS.dark]: 0x8a8272,
};

/** A flat color per material until there are textures: the range's own, or a muted one picked by name. */
function materialColor(material: string): THREE.Color
{
	const known = RANGE_COLORS[material];
	if (known !== undefined)
		return new THREE.Color(known);
	const name = material.toLowerCase();
	if (isLiquid(name))
		return new THREE.Color(name.includes("lava") ? 0xc8501e : name.includes("slime") ? 0x4f8a2f : 0x3a6ea5);
	let hash = 2166136261;
	for (let i = 0; i < name.length; i++)
		hash = Math.imul(hash ^ name.charCodeAt(i), 16777619) >>> 0;
	return new THREE.Color().setHSL((hash % 360) / 360, 0.12 + (hash >>> 9) % 20 / 100, 0.38 + (hash >>> 17) % 22 / 100);
}

/** The visible faces in one mesh, colored per vertex, so a whole map is one draw call. */
function brushGeometry(faces: readonly VisibleFace[], shade: WallShade): THREE.BufferGeometry
{
	const positions: number[] = [];
	const normals: number[] = [];
	const colors: number[] = [];
	for (const { face, pieces } of faces)
	{
		if (isHidden(face.material))
			continue;
		const n = face.plane.normal;
		// Scaled as displayed (sRGB), not in three.js's linear space, so a light level looks the same
		// on a dark wall as a bright one.
		const color = materialColor(face.material).convertLinearToSRGB().multiplyScalar(fakeContrast(n, shade)).convertSRGBToLinear();
		for (const points of pieces)
		{
			const first = points[0]!;
			for (let i = 1; i + 1 < points.length; i++)
			{
				for (const p of [first, points[i]!, points[i + 1]!])
				{
					positions.push(p.x, p.y, p.z);
					normals.push(n.x, n.y, n.z);
					colors.push(color.r, color.g, color.b);
				}
			}
		}
	}
	const geometry = new THREE.BufferGeometry();
	geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
	geometry.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
	geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
	return geometry;
}

/** Meters per side of the square chunks the map is drawn in. */
const CHUNK = 16;

/** Faces grouped into CHUNK-sized squares (by where each face's center is). */
function chunked(faces: readonly VisibleFace[]): VisibleFace[][]
{
	const chunks = new Map<string, VisibleFace[]>();
	for (const face of faces)
	{
		const points = face.face.points;
		const x = points.reduce((sum, p) => sum + p.x, 0) / points.length;
		const z = points.reduce((sum, p) => sum + p.z, 0) / points.length;
		const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
		chunks.set(key, [...chunks.get(key) ?? [], face]);
	}
	return [...chunks.values()];
}

/**
 * The map is drawn in chunks, not one mesh, so three.js skips the ones out of view and draws the
 * rest nearest first: the depth test then throws away what's hidden behind them before it's
 * shaded. Drawn as one mesh in no particular order, every wall behind every other wall got shaded,
 * which made a simple map fill-rate bound on integrated GPUs.
 */
function buildArena(scene: THREE.Scene, arena: Arena, shade: WallShade): void
{
	const material = new THREE.MeshLambertMaterial({ vertexColors: true });
	for (const faces of chunked(visibleFaces(arena.world, hidesFaces)))
		scene.add(new THREE.Mesh(brushGeometry(faces, shade), material));
	if (arena.decor.length > 0)
	{
		const liquid = new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false, side: THREE.DoubleSide });
		scene.add(new THREE.Mesh(brushGeometry(visibleFaces(arena.world, hidesFaces, arena.decor), shade), liquid));
	}
	if (arena.name === "range")
	{
		const grid = new THREE.GridHelper(120, 60, 0x55603f, 0x6b7a52);
		grid.position.y = 0.01;
		scene.add(grid);
	}
}

/** pellets: "8/10" for shots of several bullets (how many hit), shown smaller after the damage. */
function showDamage(container: HTMLElement, camera: THREE.Camera, at: THREE.Vector3, amount: number, pellets: string | null): void
{
	const projected = at.clone().project(camera);
	if (projected.z > 1)
		return;
	const label = container.appendChild(document.createElement("div"));
	label.textContent = String(amount);
	if (pellets)
	{
		const count = label.appendChild(document.createElement("span"));
		count.textContent = ` (${pellets})`;
		count.style.fontWeight = "normal";
		count.style.fontSize = "10px";
	}
	label.style.left = `${(projected.x * 0.5 + 0.5) * innerWidth}px`;
	label.style.top = `${(-projected.y * 0.5 + 0.5) * innerHeight}px`;
	label.style.color = "#ffd04a";
	label.style.fontWeight = "bold";
	// An animation, not a CSS transition: a transition started on the next frame was skipped whenever
	// the hit arrived between frames (the browser never drew the starting state), so the number
	// jumped straight to invisible. An animation always starts from its first keyframe.
	const fade = label.animate([
		{ transform: "translate(-50%, 0)", opacity: 1 },
		{ transform: "translate(-50%, -30px)", opacity: 0 },
	], { duration: 800, fill: "forwards" });
	fade.onfinish = () => label.remove();
}
