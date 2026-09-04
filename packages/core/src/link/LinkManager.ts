import { Enums, type RenderingEngine, type Types } from "@cornerstonejs/core";
import type { CameraState, LinkPolicy, Point3, VOIRange } from "../model/types";
import {
	applyCameraDiff,
	applyVoiDiff,
	cameraDiff,
	camerasClose,
	identityCameraDiff,
	resolveCamera,
	resolveVoi,
	voiClose,
	voiDiff,
} from "./linkMath";

const ZERO_VOI: VOIRange = { lower: 0, upper: 0 };

export interface LinkPair {
	primaryViewportId: string;
	comparisonViewportId: string;
	primaryElement: HTMLElement;
	comparisonElement: HTMLElement;
}

function toState(c: Types.ICamera): CameraState {
	return {
		position: c.position as Point3 | undefined,
		focalPoint: c.focalPoint as Point3 | undefined,
		viewUp: c.viewUp as Point3 | undefined,
		viewPlaneNormal: c.viewPlaneNormal as Point3 | undefined,
		parallelScale: c.parallelScale,
	};
}

function mergeState(live: Types.ICamera, next: CameraState): Types.ICamera {
	return {
		...live,
		position: next.position ?? live.position,
		focalPoint: next.focalPoint ?? live.focalPoint,
		viewUp: next.viewUp ?? live.viewUp,
		viewPlaneNormal: next.viewPlaneNormal ?? live.viewPlaneNormal,
		parallelScale: next.parallelScale ?? live.parallelScale,
	};
}

/**
 * Live camera + VOI coupling between the primary and comparison viewport of
 * each cell in a block (phase 2). Three policies per property — see
 * {@link LinkPolicy}. The arithmetic lives in `linkMath.ts`; this class is the
 * cornerstone event wiring around it.
 *
 * Axis and representation linking is *not* here: those are volume-level, one
 * controller per side, and handled by the element that owns both controllers.
 *
 * Descends from the earlier two-state `SyncManager`. The stored diff is per
 * pair, keyed by the primary viewport id.
 */
export class LinkManager {
	private readonly engine: RenderingEngine;
	private pairs: LinkPair[] = [];
	// Operational cache of the policy the owner set via `setPolicy` — needed to
	// process events. The canonical link state lives on the element that owns
	// this manager (it must survive `new LinkManager` across a compare toggle).
	private cameraPolicy: LinkPolicy = "linked";
	private voiPolicy: LinkPolicy = "linked";
	private readonly cameraDiffs = new Map<string, CameraState>();
	private readonly voiDiffs = new Map<string, VOIRange>();
	private suppress = false;
	private listeners: Array<{
		el: HTMLElement;
		type: string;
		handler: EventListener;
	}> = [];

	constructor(engine: RenderingEngine) {
		this.engine = engine;
	}

	setPairs(pairs: LinkPair[]): void {
		this.detach();
		this.pairs = pairs;
		for (const pair of pairs) {
			if (!this.cameraDiffs.has(pair.primaryViewportId))
				this.cameraDiffs.set(pair.primaryViewportId, identityCameraDiff());
			if (!this.voiDiffs.has(pair.primaryViewportId))
				this.voiDiffs.set(pair.primaryViewportId, { ...ZERO_VOI });

			const camPrimary = (() =>
				this.onCameraModified(pair, true)) as EventListener;
			const camComparison = (() =>
				this.onCameraModified(pair, false)) as EventListener;
			const voiPrimary = ((e: Event) =>
				this.onVoiModified(pair, true, e as CustomEvent)) as EventListener;
			const voiComparison = ((e: Event) =>
				this.onVoiModified(pair, false, e as CustomEvent)) as EventListener;

			pair.primaryElement.addEventListener(
				Enums.Events.CAMERA_MODIFIED,
				camPrimary,
			);
			pair.comparisonElement.addEventListener(
				Enums.Events.CAMERA_MODIFIED,
				camComparison,
			);
			pair.primaryElement.addEventListener(
				Enums.Events.VOI_MODIFIED,
				voiPrimary,
			);
			pair.comparisonElement.addEventListener(
				Enums.Events.VOI_MODIFIED,
				voiComparison,
			);

			this.listeners.push(
				{
					el: pair.primaryElement,
					type: Enums.Events.CAMERA_MODIFIED,
					handler: camPrimary,
				},
				{
					el: pair.comparisonElement,
					type: Enums.Events.CAMERA_MODIFIED,
					handler: camComparison,
				},
				{
					el: pair.primaryElement,
					type: Enums.Events.VOI_MODIFIED,
					handler: voiPrimary,
				},
				{
					el: pair.comparisonElement,
					type: Enums.Events.VOI_MODIFIED,
					handler: voiComparison,
				},
			);
		}
	}

	/**
	 * Switch a property's policy. Moving to `offset` captures the current live
	 * difference as the stored diff; moving to `linked` snaps the comparison
	 * side onto the primary immediately.
	 */
	setPolicy(prop: "camera" | "voi", policy: LinkPolicy): void {
		if (prop === "camera") this.cameraPolicy = policy;
		else this.voiPolicy = policy;

		for (const pair of this.pairs) {
			if (policy === "offset") this.captureDiff(pair, prop);
			else if (policy === "linked") this.pushPrimaryToComparison(pair, prop);
		}
	}

	/**
	 * Set a property's policy for a *fresh* comparison activation: unlike
	 * {@link setPolicy}, this always resets the stored diff to identity/zero
	 * before pushing primary → comparison, so a newly-locked pair starts at a
	 * genuinely zero offset instead of capturing whatever the two
	 * independently-defaulted sides happen to differ by.
	 */
	initPolicy(prop: "camera" | "voi", policy: LinkPolicy): void {
		if (prop === "camera") this.cameraPolicy = policy;
		else this.voiPolicy = policy;

		for (const pair of this.pairs) {
			if (prop === "camera")
				this.cameraDiffs.set(pair.primaryViewportId, identityCameraDiff());
			else this.voiDiffs.set(pair.primaryViewportId, { ...ZERO_VOI });
			if (policy !== "free") this.pushPrimaryToComparison(pair, prop);
		}
	}

	/** Zero the stored diff for a property and re-sync the comparison side onto the primary. */
	clearDiff(target: "camera" | "voi" | { axis: string }): void {
		if (typeof target !== "string") return; // axis diffs are the element's concern
		for (const pair of this.pairs) {
			if (target === "camera")
				this.cameraDiffs.set(pair.primaryViewportId, identityCameraDiff());
			else this.voiDiffs.set(pair.primaryViewportId, { ...ZERO_VOI });
			this.pushPrimaryToComparison(pair, target);
		}
	}

	private captureDiff(pair: LinkPair, prop: "camera" | "voi"): void {
		if (prop === "camera") {
			const prim = this.getCamera(pair.primaryViewportId);
			const comp = this.getCamera(pair.comparisonViewportId);
			if (prim && comp)
				this.cameraDiffs.set(pair.primaryViewportId, cameraDiff(comp, prim));
		} else {
			const prim = this.getVoi(pair.primaryViewportId);
			const comp = this.getVoi(pair.comparisonViewportId);
			if (prim && comp)
				this.voiDiffs.set(pair.primaryViewportId, voiDiff(comp, prim));
		}
	}

	private pushPrimaryToComparison(
		pair: LinkPair,
		prop: "camera" | "voi",
	): void {
		if (prop === "camera") {
			const prim = this.getCamera(pair.primaryViewportId);
			if (!prim) return;
			const diff =
				this.cameraDiffs.get(pair.primaryViewportId) ?? identityCameraDiff();
			this.applyCamera(
				pair.comparisonViewportId,
				this.cameraPolicy === "free" ? prim : applyCameraDiff(prim, diff),
			);
		} else {
			const prim = this.getVoi(pair.primaryViewportId);
			if (!prim) return;
			const diff = this.voiDiffs.get(pair.primaryViewportId) ?? ZERO_VOI;
			this.applyVoi(
				pair.comparisonViewportId,
				this.voiPolicy === "free" ? prim : applyVoiDiff(prim, diff),
			);
		}
	}

	// ─── Camera ───────────────────────────────────────────────────────────────

	private onCameraModified(pair: LinkPair, sourceIsPrimary: boolean): void {
		if (this.suppress || this.cameraPolicy === "free") return;
		const prim = this.getCamera(pair.primaryViewportId);
		const comp = this.getCamera(pair.comparisonViewportId);
		if (!prim?.position || !comp?.position) return;

		if (this.cameraPolicy === "linked") {
			if (sourceIsPrimary) this.applyCamera(pair.comparisonViewportId, prim);
			else this.applyCamera(pair.primaryViewportId, comp);
			return;
		}

		// offset
		if (sourceIsPrimary) {
			const diff =
				this.cameraDiffs.get(pair.primaryViewportId) ?? identityCameraDiff();
			const target = resolveCamera("offset", prim, diff);
			if (target) this.applyCamera(pair.comparisonViewportId, target);
		} else {
			// the user moved the comparison side — update the stored offset, leave primary alone
			this.cameraDiffs.set(pair.primaryViewportId, cameraDiff(comp, prim));
		}
	}

	// ─── VOI ──────────────────────────────────────────────────────────────────

	private onVoiModified(
		pair: LinkPair,
		sourceIsPrimary: boolean,
		event: CustomEvent,
	): void {
		if (this.suppress || this.voiPolicy === "free") return;
		const range = event.detail?.range as VOIRange | undefined;
		const prim = sourceIsPrimary ? range : this.getVoi(pair.primaryViewportId);
		const comp = sourceIsPrimary
			? this.getVoi(pair.comparisonViewportId)
			: range;
		if (!prim || !comp) return;

		if (this.voiPolicy === "linked") {
			if (sourceIsPrimary) this.applyVoi(pair.comparisonViewportId, prim);
			else this.applyVoi(pair.primaryViewportId, comp);
			return;
		}

		// offset
		if (sourceIsPrimary) {
			const diff = this.voiDiffs.get(pair.primaryViewportId) ?? ZERO_VOI;
			const target = resolveVoi("offset", prim, diff);
			if (target) this.applyVoi(pair.comparisonViewportId, target);
		} else {
			this.voiDiffs.set(pair.primaryViewportId, voiDiff(comp, prim));
		}
	}

	// ─── cornerstone access ───────────────────────────────────────────────────

	private getCamera(viewportId: string): CameraState | undefined {
		const vp = this.engine.getViewport(viewportId);
		return vp ? toState(vp.getCamera()) : undefined;
	}

	private getVoi(viewportId: string): VOIRange | undefined {
		const vp = this.engine.getViewport(viewportId) as
			| Types.IVolumeViewport
			| undefined;
		const props = vp?.getProperties?.();
		return props?.voiRange
			? { lower: props.voiRange.lower, upper: props.voiRange.upper }
			: undefined;
	}

	private applyCamera(viewportId: string, state: CameraState): void {
		const vp = this.engine.getViewport(viewportId);
		if (!vp || !state.position) return;
		const merged = mergeState(vp.getCamera(), state);
		// No-op guard: without it, a `linked` pair bounces the same value back
		// and forth on every frame of a drag, and float drift under `offset`
		// can turn that into a sustained chase.
		if (camerasClose(toState(vp.getCamera()), toState(merged))) return;
		this.suppress = true;
		try {
			vp.setCamera(merged);
			vp.render();
		} finally {
			this.suppress = false;
		}
	}

	private applyVoi(viewportId: string, range: VOIRange): void {
		const vp = this.engine.getViewport(viewportId) as
			| Types.IVolumeViewport
			| undefined;
		if (!vp || !("setProperties" in vp)) return;
		const current = this.getVoi(viewportId);
		if (current && voiClose(current, range)) return;
		this.suppress = true;
		try {
			vp.setProperties({ voiRange: range });
			vp.render();
		} finally {
			this.suppress = false;
		}
	}

	private detach(): void {
		for (const { el, type, handler } of this.listeners)
			el.removeEventListener(type, handler);
		this.listeners = [];
		this.pairs = [];
	}

	destroy(): void {
		this.detach();
		this.cameraDiffs.clear();
		this.voiDiffs.clear();
	}
}
