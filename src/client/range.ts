// Firing range: walk around and shoot the roster at blocky targets. Weapons run entirely from
// public/game/decorate.txt and modeldef.txt; press F5 to reload them after editing.
import * as THREE from "three";
import { ClassInfo } from "../shared/defs/compile";
import { Aabb, moveParams, PlayerMover, UNITS_PER_METER } from "../shared/sim/movement";
import { SimRandom } from "../shared/sim/random";
import { damageScale, TICRATE, WeaponEvent, WeaponUser } from "../shared/sim/weapons";
import { SoundPlayer } from "./audio";
import { GameDefs, loadGameDefs } from "./defs-loader";
import { ModelInstance, ModelLibrary } from "./models";
import { BLOOD_COLORS, BloodColor, Effects } from "./effects";
import { Viewmodel } from "./viewmodel";

const ROSTER = ["SS_1911", "SS_AKM", "SS_IZH43", "SS_MP40", "SS_FAMAS", "SS_SKS", "SS_AWM"];
const BASE_FOV = 74;
const TIC = 1 / TICRATE;

interface Target
{
	model: ModelInstance;
	box: THREE.Box3;
	health: number;
	respawnAt: number;
	home: THREE.Vector3;
	idle: THREE.AnimationAction | null;
	die: THREE.AnimationAction | null;
	/** 1 right after a hit, fading to 0: tints the whole character the blood color. */
	flash: number;
	materials: THREE.MeshLambertMaterial[];
}

export async function startRange(): Promise<void>
{
	const canvas = document.getElementById("view") as HTMLCanvasElement;
	const hud = document.getElementById("hud")!;
	const labels = document.getElementById("labels")!;
	document.body.appendChild(document.createElement("div")).id = "crosshair";

	const params = new URLSearchParams(location.search);
	const renderScale = Number(params.get("scale") ?? 1);
	const renderer = new THREE.WebGLRenderer({ canvas, antialias: renderScale >= 1, powerPreference: "high-performance" });
	renderer.setPixelRatio(Math.min(devicePixelRatio, 1) * renderScale);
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
	const solids: THREE.Box3[] = [];
	buildArena(scene, solids);
	// The movement code only knows boxes; the floor is one more, under the whole arena.
	const world: Aabb[] = [
		{ min: { x: -200, y: -1, z: -200 }, max: { x: 200, y: 0, z: 200 } },
		...solids.map((box) => ({ min: { ...box.min }, max: { ...box.max } })),
	];

	const library = new ModelLibrary();
	let defs = await loadGameDefs();
	const viewmodel = new Viewmodel(defs, library);
	const sounds = new SoundPlayer(Number(params.get("volume") ?? 0.5));
	void sounds.setSounds(defs.sounds);
	// Hitboxes are the player's collision box, like Doom and Quake (32 units wide, 56 tall).
	const hitbox = moveParams(defs.classes.get("ss_player")!);
	const targets = await spawnTargets(scene, library, hitbox.radius, hitbox.height);
	await placeProps(scene, library);

	const random = new SimRandom(1984);
	// The two ammo rules a host will choose; here they come from the URL.
	const rules = { selectEmpty: params.has("selectempty"), autoSwitch: params.has("autoswitch") };
	let user = makeUser(defs, random, rules);
	let playerClasses = playerClassesOf(defs);
	let playerClass = 0;
	const mover = new PlayerMover(moveParams(playerClasses[playerClass]!));
	mover.position.z = 8;
	const player = { yaw: 0, pitch: 0 };
	// Positions at the last two tics, so the camera can interpolate between them.
	const eyeCurrent = new THREE.Vector3(mover.position.x, mover.position.y + mover.params.viewHeight, mover.position.z);
	const eyePrevious = eyeCurrent.clone();
	let weaponIndex = 0;
	user.select(ROSTER[weaponIndex]!);

	const keys = new Set<string>();
	const buttons = { fire: false, alt: false, zoom: false, reload: false };
	// A click can be shorter than a tic (28 ms); remember it until the sim has seen it once.
	const pressed = { fire: false, alt: false, zoom: false, reload: false };
	const bloodParam = params.get("blood");
	let shotsFired = 0;
	const effects = new Effects(scene, bloodParam && bloodParam in BLOOD_COLORS ? (bloodParam as BloodColor) : "red");
	let lastHit = "";
	let zoom = 1;

	addEventListener("keydown", (e) =>
	{
		keys.add(e.code);
		const digit = Number(e.key);
		if (digit >= 1 && digit <= ROSTER.length)
			selectWeapon(digit - 1);
		if (e.code === "KeyZ")
			buttons.zoom = pressed.zoom = true;
		if (e.code === "KeyR")
			buttons.reload = pressed.reload = true;
		// F5 is "refresh" anyway; here it refreshes the weapon files and models without losing your place.
		if (e.code === "F5")
		{
			e.preventDefault();
			void reloadDefs();
		}
		if (e.code === "KeyM")
		{
			playerClass = (playerClass + 1) % playerClasses.length;
			mover.params = moveParams(playerClasses[playerClass]!);
		}
		if (e.code === "KeyB")
		{
			const colors = Object.keys(BLOOD_COLORS) as BloodColor[];
			effects.bloodColor = colors[(colors.indexOf(effects.bloodColor) + 1) % colors.length]!;
		}
		if (e.code === "KeyH")
			viewmodel.hand = viewmodel.hand === "center" ? "right" : viewmodel.hand === "right" ? "left" : "center";
	});
	addEventListener("keyup", (e) =>
	{
		keys.delete(e.code);
		if (e.code === "KeyZ")
			buttons.zoom = false;
		if (e.code === "KeyR")
			buttons.reload = false;
	});
	addEventListener("mousedown", (e) =>
	{
		// A click that grabs the mouse is only that; it shouldn't also fire.
		if (document.pointerLockElement !== canvas)
		{
			if (e.target === canvas)
				canvas.requestPointerLock?.();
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
			return;
		buttons.fire = buttons.alt = buttons.zoom = buttons.reload = false;
		pressed.fire = pressed.alt = pressed.zoom = pressed.reload = false;
		keys.clear();
	});
	addEventListener("wheel", (e) => cycleWeapon(e.deltaY > 0 ? 1 : -1));
	addEventListener("mousemove", (e) =>
	{
		if (document.pointerLockElement !== canvas)
			return;
		const sensitivity = 0.0022 / zoom;
		player.yaw -= e.movementX * sensitivity;
		player.pitch = THREE.MathUtils.clamp(player.pitch - e.movementY * sensitivity, -1.5, 1.5);
	});

	function selectWeapon(index: number): void
	{
		if (user.select(ROSTER[index]!))
			weaponIndex = index;
	}

	/** The wheel steps over weapons you can't select (empty ones, unless ?selectempty). */
	function cycleWeapon(step: number): void
	{
		// Auto-switch can change weapons behind our back, so start from what's actually out.
		const current = (user.pending ?? user.ready)?.info.name;
		const from = current ? ROSTER.indexOf(current) : weaponIndex;
		for (let i = 1; i < ROSTER.length; i++)
		{
			const index = (from + step * i + ROSTER.length * i) % ROSTER.length;
			if (user.canSelect(ROSTER[index]!))
			{
				selectWeapon(index);
				return;
			}
		}
	}

	async function reloadDefs(): Promise<void>
	{
		try
		{
			defs = await loadGameDefs();
			const current = user.ready?.info.name ?? ROSTER[weaponIndex]!;
			user = makeUser(defs, random, rules);
			user.select(current);
			library.clear();
			viewmodel.setDefs(defs);
			void sounds.setSounds(defs.sounds);
			playerClasses = playerClassesOf(defs);
			playerClass = Math.min(playerClass, playerClasses.length - 1);
			mover.params = moveParams(playerClasses[playerClass]!);
			lastHit = `reloaded definitions and models (${defs.warnings.length} warnings)`;
		}
		catch (error)
		{
			lastHit = `reload failed: ${(error as Error).message}`;
			console.error(error);
		}
	}

	// Scripted control for automated screenshots.
	(window as unknown as Record<string, unknown>).__range = {
		select: (name: string) => selectWeapon(ROSTER.indexOf(name)),
		fire: (on: boolean) => { buttons.fire = on; pressed.fire ||= on; },
		alt: (on: boolean) => { buttons.alt = on; pressed.alt ||= on; },
		zoom: (on: boolean) => { buttons.zoom = on; pressed.zoom ||= on; },
		reload: (on: boolean) => { buttons.reload = on; pressed.reload ||= on; },
		look: (yaw: number, pitch: number) => { player.yaw = yaw; player.pitch = pitch; },
		hand: (hand: "center" | "right" | "left") => { viewmodel.hand = hand; },
		blood: (color: BloodColor) => { effects.bloodColor = color; },
		effects,
		shots: () => shotsFired,
		viewmodel,
		sounds,
		user: () => user,
		state: () => ({ weapon: user.ready?.info.name, sprite: user.psprite.sprite, frame: user.psprite.frame, y: user.psprite.y, lastHit }),
	};

	const bobState = { phase: 0, amount: 0 };
	let accumulator = 0;
	let last = performance.now();
	let frames = 0, fpsTime = 0, fps = 0;

	function simTic(): void
	{
		const axis = (plus: string, minus: string) => (keys.has(plus) ? 1 : 0) - (keys.has(minus) ? 1 : 0);
		mover.tick({ forward: axis("KeyW", "KeyS"), side: axis("KeyD", "KeyA"), jump: keys.has("Space"), yaw: player.yaw }, world);
		eyePrevious.copy(eyeCurrent);
		eyeCurrent.set(mover.position.x, mover.position.y + mover.params.viewHeight, mover.position.z);

		user.tick({ fire: buttons.fire || pressed.fire, altFire: buttons.alt || pressed.alt, zoom: buttons.zoom || pressed.zoom, reload: buttons.reload || pressed.reload });
		pressed.fire = pressed.alt = pressed.zoom = pressed.reload = false;
		for (const event of user.events.splice(0))
			handleEvent(event);
		viewmodel.afterTic(user);

		const speed = mover.onGround ? mover.horizontalSpeed : 0;
		const bobTarget = user.bob ? Math.min(speed / mover.params.maxSpeed, 1) : 0;
		bobState.amount += (bobTarget - bobState.amount) * (bobTarget < bobState.amount ? 0.45 : 0.2);
		bobState.phase += speed * TIC * 1.6;
	}

	function handleEvent(event: WeaponEvent): void
	{
		switch (event.type)
		{
			case "hitscan":
				fireHitscan(event);
				break;
			case "flash":
				viewmodel.muzzleFlash(event.rounds);
				break;
			case "zoom":
				zoom = event.factor;
				break;
			// Your own weapon: on your channels, not positional.
			case "sound":
				sounds.play(event.name, { source: mover, channel: event.channel, flags: event.flags, volume: event.volume, attenuation: event.attenuation, pitch: event.pitch });
				break;
		}
	}

	function fireHitscan(event: Extract<WeaponEvent, { type: "hitscan" }>): void
	{
		shotsFired++;
		const info = defs.classes.get(event.weapon.toLowerCase());
		// The sim's own eye position, not the camera's: the camera only catches up at render time.
		const origin = new THREE.Vector3(mover.position.x, mover.position.y + mover.params.viewHeight, mover.position.z);
		const damageByTarget = new Map<Target, number>();
		const hitPoints = new Map<Target, THREE.Vector3[]>();
		let hitDistance = 0;
		// One impact sound per shot, not one per pellet.
		let impact: THREE.Vector3 | null = null;

		for (const bullet of event.bullets)
		{
			// Doom angles: positive yaw turns left, positive pitch looks up.
			const direction = new THREE.Vector3(0, 0, -1)
				.applyEuler(new THREE.Euler(player.pitch + bullet.pitch * THREE.MathUtils.DEG2RAD, player.yaw + bullet.yaw * THREE.MathUtils.DEG2RAD, 0, "YXZ"));
			const ray = new THREE.Ray(origin, direction);
			// Nothing past the weapon's range exists for this bullet (Doom's MISSILERANGE).
			let best = event.range;
			let bestTarget: Target | null = null;
			const point = new THREE.Vector3();
			let hitSomething = false;

			if (direction.y < 0)
			{
				best = Math.min(best, origin.y / -direction.y);
				hitSomething = best < event.range;
			}

			for (const box of solids)
			{
				if (ray.intersectBox(box, point) && point.distanceTo(origin) < best)
				{
					best = point.distanceTo(origin);
					hitSomething = true;
				}
			}
			for (const target of targets)
			{
				if (target.health > 0 && ray.intersectBox(target.box, point) && point.distanceTo(origin) < best)
				{
					best = point.distanceTo(origin);
					bestTarget = target;
				}
			}

			const end = ray.at(best, new THREE.Vector3());
			if (bestTarget)
			{
				const scale = info ? damageScale(info, best) : 1;
				const hits = hitPoints.get(bestTarget) ?? [];
				hits.push(end);
				hitPoints.set(bestTarget, hits);
				damageByTarget.set(bestTarget, (damageByTarget.get(bestTarget) ?? 0) + bullet.damage * scale);
				hitDistance = best;
			}
			else if (hitSomething)
			{
				effects.gunshot(end, origin, bullet.damage);
				impact ??= end;
			}
		}

		for (const [target, damage] of damageByTarget)
		{
			target.health -= damage;
			target.flash = 1;
			// One blood burst per target per shot, sized by the shot's total damage.
			const points = hitPoints.get(target)!;
			const center = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
			effects.blood(center, origin, damage);
			sounds.play("bullet/flesh", { position: center });
			showDamage(labels, camera, target.box.getCenter(new THREE.Vector3()).setY(target.box.max.y + 0.2), Math.round(damage));
			if (target.health <= 0)
				killTarget(target);
		}
		if (impact)
			sounds.play("bullet/impact", { position: impact });
		if (damageByTarget.size > 0)
		{
			const total = [...damageByTarget.values()].reduce((a, b) => a + b, 0);
			lastHit = `${tag(info)}: ${Math.round(total)} damage at ${hitDistance.toFixed(1)} m (${event.bullets.length} bullet${event.bullets.length > 1 ? "s" : ""})`;
		}
	}

	renderer.setAnimationLoop(() =>
	{
		const now = performance.now();
		const dt = Math.min((now - last) / 1000, 0.25);
		last = now;
		frames++;
		fpsTime += dt;
		if (fpsTime >= 0.5)
		{
			fps = frames / fpsTime;
			frames = 0;
			fpsTime = 0;
		}

		accumulator += dt;
		while (accumulator >= TIC)
		{
			simTic();
			accumulator -= TIC;
		}

		const width = innerWidth, height = innerHeight;
		const pixelWidth = Math.floor(width * renderer.getPixelRatio());
		if (canvas.width !== pixelWidth)
			renderer.setSize(width, height, false);

		camera.position.lerpVectors(eyePrevious, eyeCurrent, accumulator / TIC);
		camera.rotation.set(player.pitch, player.yaw, 0);
		const targetFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV) / 2) / zoom));
		camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 18);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld();
		sounds.updateListener(camera);

		const flashColor = new THREE.Color(effects.bloodHex);
		for (const target of targets)
		{
			target.model.mixer?.update(dt);
			if (target.flash > 0)
			{
				// About 4 tics of flash, like a hurt flash in an arena shooter.
				target.flash = Math.max(0, target.flash - dt * 9);
				for (const material of target.materials)
					material.emissive.copy(flashColor).multiplyScalar(target.flash * 0.9);
			}
			if (target.health <= 0 && now >= target.respawnAt)
				respawnTarget(target);
		}
		effects.update(dt);

		viewmodel.camera.aspect = width / height;
		viewmodel.camera.updateProjectionMatrix();
		const bob = { x: Math.cos(bobState.phase) * 0.012 * bobState.amount, y: -Math.abs(Math.sin(bobState.phase)) * 0.014 * bobState.amount };
		viewmodel.update(user, accumulator / TIC, dt, bob);

		renderer.info.reset();
		renderer.clear();
		renderer.render(scene, camera);
		// The gun gets its own depth so it never clips into walls, like every FPS since Quake.
		renderer.clearDepth();
		renderer.render(viewmodel.scene, viewmodel.camera);

		const sprite = user.psprite;
		const label = user.ready ? [...user.ready.info.labels].find(([, index]) => index === sprite.state?.index)?.[0] : undefined;
		const ammoType = user.property("weapon.ammotype");
		hud.textContent = [
			`${tag(playerClasses[playerClass])} movement   ${Math.round(mover.horizontalSpeed * UNITS_PER_METER)} ups${mover.onGround ? "" : "   (air)"}`,
			`${tag(user.ready?.info)}${user.pending ? ` -> ${tag(user.pending.info)}` : ""}   ${ammoText(user, ammoType)}   zoom ${zoom.toFixed(1)}x   hand ${viewmodel.hand}   blood ${effects.bloodColor}`,
			`state ${sprite.sprite} ${sprite.frame} tics ${sprite.tics}${label ? ` (${label})` : ""}   y ${sprite.y}   refire ${user.refire}`,
			lastHit,
			`${fps.toFixed(0)} fps   ${renderer.info.render.calls} draw calls   ${renderer.info.render.triangles} tris`,
			"",
			"click to look  WASD move  Space jump  M movement  LMB fire  RMB alt/zoom  Z zoom  1-7 weapons  R reload  H hand  B blood color  F5 reload weapon files and models",
			...defs.warnings.slice(0, 4),
		].join("\n");
	});

	// Targets
	function killTarget(target: Target): void
	{
		target.respawnAt = performance.now() + 2500;
		target.idle?.stop();
		target.die?.reset().play();
	}

	function respawnTarget(target: Target): void
	{
		target.health = 100;
		target.die?.stop();
		target.idle?.reset().play();
	}

}

/** "loaded 1/2   reserve 14" for weapons with a clip (barrels, tube or magazine: "clip" is RRWM's word), else the ammo pool. */
function ammoText(user: WeaponUser, ammoType: unknown): string
{
	const held = user.ready;
	const pool = ammoType ? user.ammo.get(String(ammoType).toLowerCase()) ?? 0 : "-";
	if (!held || held.clipCapacity <= 0)
		return `ammo ${pool}`;
	return `loaded ${held.clip}/${held.clipCapacity}   reserve ${pool}${held.sequence !== "none" ? ` (${held.sequence})` : ""}`;
}

/** The in-game name (Tag), falling back to the class name. */
function tag(info: ClassInfo | undefined): string
{
	return info ? String(info.properties.get("tag")?.[0] ?? info.name) : "-";
}

/** Every PlayerPawn class in the definitions, the default (SS_Player) first. */
function playerClassesOf(defs: GameDefs): ClassInfo[]
{
	const players = [...defs.classes.values()].filter((info) => info.root === "playerpawn" && info.name !== "PlayerPawn");
	return players.sort((a, b) => (a.name === "SS_Player" ? -1 : b.name === "SS_Player" ? 1 : 0));
}

function makeUser(defs: GameDefs, random: SimRandom, rules: { selectEmpty: boolean; autoSwitch: boolean }): WeaponUser
{
	const user = new WeaponUser(random, defs.classes);
	user.selectEmpty = rules.selectEmpty;
	user.autoSwitch = rules.autoSwitch;
	for (const name of ROSTER)
	{
		if (!defs.classes.has(name.toLowerCase()))
			continue;
		const held = user.give(name);
		const ammo = held.info.properties.get("weapon.ammotype")?.[0];
		if (ammo)
			user.giveAmmo(String(ammo), 9999);
	}
	return user;
}

function buildArena(scene: THREE.Scene, solids: THREE.Box3[]): void
{
	const ground = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), new THREE.MeshLambertMaterial({ color: 0x7d8f62 }));
	ground.rotation.x = -Math.PI / 2;
	scene.add(ground);
	const grid = new THREE.GridHelper(120, 60, 0x55603f, 0x6b7a52);
	grid.position.y = 0.01;
	scene.add(grid);

	// Distance markers and some cover, all plain boxes so the map side stays as cheap as possible.
	const blockMaterial = new THREE.MeshLambertMaterial({ color: 0xb9b1a0 });
	const darkMaterial = new THREE.MeshLambertMaterial({ color: 0x8a8272 });
	const addBlock = (x: number, z: number, w: number, h: number, d: number, material = blockMaterial) =>
	{
		const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
		mesh.position.set(x, h / 2, z);
		scene.add(mesh);
		solids.push(new THREE.Box3().setFromObject(mesh));
	};
	for (const z of [-5, -15, -30, -50])
	{
		addBlock(-6, z, 1, 0.5, 1, darkMaterial);
		addBlock(6, z, 1, 0.5, 1, darkMaterial);
	}
	addBlock(-9, -10, 2, 2, 2);
	addBlock(10, -22, 4, 1.2, 1);
	addBlock(-12, -40, 6, 3, 1);
	addBlock(0, -70, 40, 6, 2);
	// Movement test bits: stairs (0.25 m steps, under the 18-unit step height), a platform you can
	// jump onto (Quake's jump clears about 1.4 m), and one you can't (2 m).
	for (let i = 1; i <= 4; i++)
		addBlock(13, 4 - i * 1.2, 3, 0.25 * i, 1.2, darkMaterial);
	addBlock(13, -3.5, 3, 1.0, 2.4);
	addBlock(16.5, 2, 2, 1.2, 2);
	addBlock(16.5, -1, 2, 2, 2);
	addBlock(-20, -30, 1, 6, 80);
	addBlock(20, -30, 1, 6, 80);
}

async function spawnTargets(scene: THREE.Scene, library: ModelLibrary, radius: number, height: number): Promise<Target[]>
{
	const spots: [number, number, string][] = [[-2, -5, "a"], [2, -5, "k"], [-3, -15, "c"], [3, -15, "r"], [0, -30, "g"], [-4, -50, "m"], [4, -50, "h"]];
	const targets: Target[] = [];
	for (const [x, z, letter] of spots)
	{
		const model = await library.instantiate(`/game/models/players/character-${letter}.glb`);
		const size = new THREE.Box3().setFromObject(model.root).getSize(new THREE.Vector3());
		model.root.scale.setScalar(1.8 / size.y);
		model.root.position.set(x, 0, z);
		scene.add(model.root);
		model.root.updateMatrixWorld(true);
		const box = new THREE.Box3(new THREE.Vector3(x - radius, 0, z - radius), new THREE.Vector3(x + radius, height, z + radius));

		const idleClip = model.clips.get("idle");
		const dieClip = model.clips.get("die");
		const idle = idleClip && model.mixer ? model.mixer.clipAction(idleClip) : null;
		const die = dieClip && model.mixer ? model.mixer.clipAction(dieClip) : null;
		if (die)
		{
			die.setLoop(THREE.LoopOnce, 1);
			die.clampWhenFinished = true;
		}
		idle?.play();
		const materials: THREE.MeshLambertMaterial[] = [];
		model.root.traverse((node) =>
		{
			const mesh = node as THREE.Mesh;
			if (mesh.isMesh)
				materials.push(...([] as THREE.Material[]).concat(mesh.material) as THREE.MeshLambertMaterial[]);
		});
		targets.push({ model, box, health: 100, respawnAt: 0, home: model.root.position.clone(), idle, die, flash: 0, materials });
	}
	return targets;
}

async function placeProps(scene: THREE.Scene, library: ModelLibrary): Promise<void>
{
	for (const [x, z] of [[-4, 2], [4.5, 1], [8, -12]])
	{
		const crate = await library.instantiate("/game/models/pickups/crate.glb");
		crate.root.position.set(x!, 0, z!);
		crate.root.scale.setScalar(1.2);
		scene.add(crate.root);
	}
	const grenade = await library.instantiate("/game/models/pickups/grenade.glb");
	grenade.root.position.set(-3.6, 0.55, 2);
	scene.add(grenade.root);
}


function showDamage(container: HTMLElement, camera: THREE.Camera, at: THREE.Vector3, amount: number): void
{
	const projected = at.clone().project(camera);
	if (projected.z > 1)
		return;
	const label = container.appendChild(document.createElement("div"));
	label.textContent = String(amount);
	label.style.left = `${(projected.x * 0.5 + 0.5) * innerWidth}px`;
	label.style.top = `${(-projected.y * 0.5 + 0.5) * innerHeight}px`;
	label.style.color = "#ffd04a";
	label.style.fontWeight = "bold";
	label.style.transition = "transform 0.8s, opacity 0.8s";
	requestAnimationFrame(() =>
	{
		label.style.transform = "translate(-50%, -30px)";
		label.style.opacity = "0";
	});
	setTimeout(() => label.remove(), 900);
}
