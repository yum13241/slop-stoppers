// Names over other players' heads. A tag only shows while you could see the player's head (a ray
// from your eye gets there without hitting the map), so tags never give away anyone behind a wall,
// and they fade out with distance.
import * as THREE from "three";
import { World } from "../shared/world/world";

/** How far above the feet a tag sits, in meters (the models are 1.8 m tall). */
const TAG_HEIGHT = 2.05;
/** Where the line of sight is aimed: about the top of the head. */
const HEAD_HEIGHT = 1.7;
/** Tags start fading here and are gone at the far distance, in meters. */
const FADE_NEAR = 20;
const FADE_FAR = 35;

export interface TagTarget
{
	id: number;
	name: string;
	/** The feet, where the player is drawn this frame. */
	position: THREE.Vector3;
}

export class NameTags
{
	private readonly root = document.body.appendChild(document.createElement("div"));
	private readonly tags = new Map<number, HTMLDivElement>();
	private readonly projected = new THREE.Vector3();
	private readonly head = new THREE.Vector3();
	private readonly toHead = new THREE.Vector3();
	/** How far the last visibility() check found the head, in meters. */
	private distance = 0;

	constructor(private readonly world: World)
	{
		this.root.id = "tags";
	}

	update(camera: THREE.Camera, targets: readonly TagTarget[]): void
	{
		const shown = new Set<number>();
		for (const target of targets)
		{
			const opacity = this.visibility(camera, target);
			if (opacity <= 0)
				continue;
			shown.add(target.id);
			let tag = this.tags.get(target.id);
			if (!tag)
			{
				tag = this.root.appendChild(document.createElement("div"));
				this.tags.set(target.id, tag);
			}
			if (tag.textContent !== target.name)
				tag.textContent = target.name;
			tag.style.left = `${(this.projected.x * 0.5 + 0.5) * innerWidth}px`;
			tag.style.top = `${(-this.projected.y * 0.5 + 0.5) * innerHeight}px`;
			tag.style.opacity = opacity.toFixed(2);
			// Nearer tags on top, where players stand in line.
			tag.style.zIndex = String(Math.round(FADE_FAR - this.distance) * 10);
		}
		for (const [id, tag] of this.tags)
		{
			if (shown.has(id))
				continue;
			tag.remove();
			this.tags.delete(id);
		}
	}

	/** 0 when the tag shouldn't show; leaves the tag's screen position in this.projected. */
	private visibility(camera: THREE.Camera, target: TagTarget): number
	{
		this.projected.copy(target.position).setY(target.position.y + TAG_HEIGHT).project(camera);
		// Behind you, or off the screen.
		if (this.projected.z > 1 || Math.abs(this.projected.x) > 1.1 || Math.abs(this.projected.y) > 1.1)
			return 0;
		this.head.copy(target.position).setY(target.position.y + HEAD_HEIGHT);
		this.toHead.subVectors(this.head, camera.position);
		const distance = this.distance = this.toHead.length();
		if (distance >= FADE_FAR)
			return 0;
		if (distance > 0.01)
		{
			const along = this.toHead.divideScalar(distance);
			const trace = this.world.traceRay(camera.position, along, distance);
			if (trace.fraction < 1)
				return 0;
		}
		return distance <= FADE_NEAR ? 1 : (FADE_FAR - distance) / (FADE_FAR - FADE_NEAR);
	}
}
