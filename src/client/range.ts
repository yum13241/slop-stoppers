// Firing range: walk around and shoot the roster at blocky targets. Weapons run entirely from
// public/game/decorate.txt and modeldef.txt; press R to reload them after editing.
import * as THREE from "three";
import { ClassInfo } from "../shared/defs/compile";
import { SimRandom } from "../shared/sim/random";
import { TICRATE, WeaponEvent, WeaponUser } from "../shared/sim/weapons";
import { GameDefs, loadGameDefs } from "./defs-loader";
import { ModelInstance, ModelLibrary } from "./models";
import { BLOOD_COLORS, BloodColor, Effects } from "./effects";
import { Viewmodel } from "./viewmodel";

const ROSTER = ["SS_1911", "SS_AK47", "SS_DoubleShotgun", "SS_MP40", "SS_FAMAS", "SS_SKS", "SS_AWM"];
const EYE_HEIGHT = 1.6;
const MOVE_SPEED = 7;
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
	const player = { position: new THREE.Vector3(0, 0, 8), velocity: new THREE.Vector3(), yaw: 0, pitch: 0 };

	const solids: THREE.Box3[] = [];
	buildArena(scene, solids);

	const library = new ModelLibrary();
	let defs = await loadGameDefs();
	const viewmodel = new Viewmodel(defs, library);
	const targets = await spawnTargets(scene, library);
	await placeProps(scene, library);

	const random = new SimRandom(1984);
	let user = makeUser(defs, random);
	let weaponIndex = 0;
	user.select(ROSTER[weaponIndex]!);

	const keys = new Set<string>();
	const buttons = { fire: false, alt: false, zoom: false };
	// A click can be shorter than a tic (28 ms); remember it until the sim has seen it once.
	const pressed = { fire: false, alt: false, zoom: false };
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
			void reloadDefs();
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
	});
	canvas.addEventListener("click", () => canvas.requestPointerLock?.());
	addEventListener("mousedown", (e) =>
	{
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
	addEventListener("wheel", (e) => selectWeapon((weaponIndex + (e.deltaY > 0 ? 1 : ROSTER.length - 1)) % ROSTER.length));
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
		weaponIndex = index;
		user.select(ROSTER[index]!);
	}

	async function reloadDefs(): Promise<void>
	{
		try
		{
			defs = await loadGameDefs();
			const current = user.ready?.info.name ?? ROSTER[weaponIndex]!;
			user = makeUser(defs, random);
			user.select(current);
			library.clear();
			viewmodel.setDefs(defs);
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
		look: (yaw: number, pitch: number) => { player.yaw = yaw; player.pitch = pitch; },
		hand: (hand: "center" | "right" | "left") => { viewmodel.hand = hand; },
		blood: (color: BloodColor) => { effects.bloodColor = color; },
		effects,
		shots: () => shotsFired,
		viewmodel,
		state: () => ({ weapon: user.ready?.info.name, sprite: user.psprite.sprite, frame: user.psprite.frame, y: user.psprite.y, lastHit }),
	};

	const bobState = { phase: 0, amount: 0 };
	let accumulator = 0;
	let last = performance.now();
	let frames = 0, fpsTime = 0, fps = 0;

	function simTic(): void
	{
		const forward = new THREE.Vector3(-Math.sin(player.yaw), 0, -Math.cos(player.yaw));
		const right = new THREE.Vector3(-forward.z, 0, forward.x);
		const wish = new THREE.Vector3();
		if (keys.has("KeyW")) wish.add(forward);
		if (keys.has("KeyS")) wish.sub(forward);
		if (keys.has("KeyD")) wish.add(right);
		if (keys.has("KeyA")) wish.sub(right);
		if (wish.lengthSq() > 0)
			wish.normalize().multiplyScalar(MOVE_SPEED);
		player.velocity.lerp(wish, 0.35);
		moveWithCollision(player.position, player.velocity.clone().multiplyScalar(TIC), solids);

		user.tick({ fire: buttons.fire || pressed.fire, altFire: buttons.alt || pressed.alt, zoom: buttons.zoom || pressed.zoom });
		pressed.fire = pressed.alt = pressed.zoom = false;
		for (const event of user.events.splice(0))
			handleEvent(event);
		viewmodel.afterTic(user);

		const speed = player.velocity.length();
		const bobTarget = user.bob ? Math.min(speed / MOVE_SPEED, 1) : 0;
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
				viewmodel.muzzleFlash();
				break;
			case "zoom":
				zoom = event.factor;
				break;
		}
	}

	function fireHitscan(event: Extract<WeaponEvent, { type: "hitscan" }>): void
	{
		shotsFired++;
		const info = defs.classes.get(event.weapon.toLowerCase());
		const falloff = info?.properties.get("weapon.falloff") ?? [1000, 1000, 1];
		const [near, far, minFraction] = falloff.map(Number) as [number, number, number];
		// The sim's own eye position, not the camera's: the camera only catches up at render time.
		const origin = new THREE.Vector3(player.position.x, EYE_HEIGHT, player.position.z);
		const damageByTarget = new Map<Target, number>();
		const hitPoints = new Map<Target, THREE.Vector3[]>();
		let hitDistance = 0;

		for (const bullet of event.bullets)
		{
			// Doom angles: positive yaw turns left, positive pitch looks up.
			const direction = new THREE.Vector3(0, 0, -1)
				.applyEuler(new THREE.Euler(player.pitch + bullet.pitch * THREE.MathUtils.DEG2RAD, player.yaw + bullet.yaw * THREE.MathUtils.DEG2RAD, 0, "YXZ"));
			const ray = new THREE.Ray(origin, direction);
			let best = 200;
			let bestTarget: Target | null = null;
			const point = new THREE.Vector3();
			let hitSomething = false;

			if (direction.y < 0)
			{
				best = Math.min(best, origin.y / -direction.y);
				hitSomething = best < 200;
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
				const scale = best <= near ? 1 : best >= far ? minFraction : 1 - (1 - minFraction) * ((best - near) / (far - near));
				const hits = hitPoints.get(bestTarget) ?? [];
				hits.push(end);
				hitPoints.set(bestTarget, hits);
				damageByTarget.set(bestTarget, (damageByTarget.get(bestTarget) ?? 0) + event.damage * scale);
				hitDistance = best;
			}
			else if (hitSomething)
				effects.gunshot(end, origin, event.damage);
		}

		for (const [target, damage] of damageByTarget)
		{
			target.health -= damage;
			target.flash = 1;
			// One blood burst per target per shot, sized by the shot's total damage.
			const points = hitPoints.get(target)!;
			const center = points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
			effects.blood(center, origin, damage);
			showDamage(labels, camera, target.box.getCenter(new THREE.Vector3()).setY(target.box.max.y + 0.2), Math.round(damage));
			if (target.health <= 0)
				killTarget(target);
		}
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

		camera.position.set(player.position.x, EYE_HEIGHT, player.position.z);
		camera.rotation.set(player.pitch, player.yaw, 0);
		const targetFov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(BASE_FOV) / 2) / zoom));
		camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 18);
		camera.aspect = width / height;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld();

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
			`${tag(user.ready?.info)}${user.pending ? ` -> ${tag(user.pending.info)}` : ""}   ammo ${ammoType ? user.ammo.get(String(ammoType).toLowerCase()) ?? 0 : "-"}   zoom ${zoom.toFixed(1)}x   hand ${viewmodel.hand}   blood ${effects.bloodColor}`,
			`state ${sprite.sprite} ${sprite.frame} tics ${sprite.tics}${label ? ` (${label})` : ""}   y ${sprite.y}   refire ${user.refire}${user.ready?.unchambered ? "   UNCHAMBERED" : ""}`,
			lastHit,
			`${fps.toFixed(0)} fps   ${renderer.info.render.calls} draw calls   ${renderer.info.render.triangles} tris`,
			"",
			"click to look  WASD move  LMB fire  RMB alt/zoom  Z zoom  1-7 weapons  H hand  B blood color  R reload weapon files and models",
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

/** The in-game name (Tag), falling back to the class name. */
function tag(info: ClassInfo | undefined): string
{
	return info ? String(info.properties.get("tag")?.[0] ?? info.name) : "-";
}

function makeUser(defs: GameDefs, random: SimRandom): WeaponUser
{
	const user = new WeaponUser(random, defs.classes);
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
	addBlock(-20, -30, 1, 6, 80);
	addBlock(20, -30, 1, 6, 80);
}

async function spawnTargets(scene: THREE.Scene, library: ModelLibrary): Promise<Target[]>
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
		const box = new THREE.Box3().setFromObject(model.root);
		// Arms stick out in the bind pose; a body-width box is closer to what people expect to hit.
		const center = box.getCenter(new THREE.Vector3());
		box.min.x = center.x - 0.35;
		box.max.x = center.x + 0.35;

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

function moveWithCollision(position: THREE.Vector3, delta: THREE.Vector3, solids: THREE.Box3[]): void
{
	// Axis-separated so you slide along walls instead of sticking to them.
	const radius = 0.4;
	for (const axis of ["x", "z"] as const)
	{
		position[axis] += delta[axis];
		for (const box of solids)
		{
			if (box.max.y < 0.6)
				continue;
			const inside = position.x > box.min.x - radius && position.x < box.max.x + radius && position.z > box.min.z - radius && position.z < box.max.z + radius;
			if (!inside)
				continue;
			position[axis] = delta[axis] > 0 ? box.min[axis] - radius : box.max[axis] + radius;
		}
	}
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
