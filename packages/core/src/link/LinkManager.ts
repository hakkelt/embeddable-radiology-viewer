import type { CameraState, LinkPolicy, VOIRange } from "../model/types";
import type { Renderer } from "../render/Renderer";
import {
	applyCameraDiff,
	applyVoiDiff,
	cameraDiff,
	identityCameraDiff,
	resolveCamera,
	resolveVoi,
	voiDiff,
} from "./linkMath";

const ZERO_VOI: VOIRange = { lower: 0, upper: 0 };

export interface LinkPair {
	primaryViewportId: string;
	comparisonViewportId: string;
	primaryElement: HTMLElement;
	comparisonElement: HTMLElement;
}

/**
 * The arithmetic and viewport access for one linkable property, so the
 * manager below states each rule once instead of once per property. `T` never
 * appears in the interface {@link LinkChannel} exposes, which is what lets the
 * manager hold camera and VOI in the same shape.
 */
interface ChannelOps<T> {
	identity: () => T;
	/** The property's current value on a viewport, or undefined if unreadable. */
	read: (viewportId: string) => T | undefined;
	/** Write it back, guarded against no-op churn and re-entrant events. */
	write: (viewportId: string, value: T) => void;
	/** comparison-minus-primary. */
	diff: (comparison: T, primary: T) => T;
	applyDiff: (primary: T, diff: T) => T;
	resolve: (policy: LinkPolicy, primary: T, diff: T) => T | undefined;
	/** Reject a value too incomplete to link from (a camera with no position). */
	usable: (value: T) => boolean;
}

/** The property-agnostic surface {@link LinkManager} drives. */
interface Channel {
	policy: LinkPolicy;
	reset(primaryId: string): void;
	capture(primaryId: string, comparisonId: string): void;
	push(primaryId: string, comparisonId: string): void;
	/**
	 * One camera or window change. `eventValue` is the value carried by
	 * the event when it has one (VOI does; camera does not) — otherwise the
	 * source viewport is read.
	 */
	handle(
		primaryId: string,
		comparisonId: string,
		sourceIsPrimary: boolean,
		eventValue: unknown,
	): void;
	clear(): void;
}

class LinkChannel<T> implements Channel {
	policy: LinkPolicy = "linked";
	private readonly diffs = new Map<string, T>();

	constructor(private readonly ops: ChannelOps<T>) {}

	reset(primaryId: string): void {
		this.diffs.set(primaryId, this.ops.identity());
	}

	/** Seed the stored diff only if this pair has none yet (setPairs re-runs). */
	seed(primaryId: string): void {
		if (!this.diffs.has(primaryId)) this.reset(primaryId);
	}

	capture(primaryId: string, comparisonId: string): void {
		const prim = this.ops.read(primaryId);
		const comp = this.ops.read(comparisonId);
		if (prim && comp) this.diffs.set(primaryId, this.ops.diff(comp, prim));
	}

	push(primaryId: string, comparisonId: string): void {
		const prim = this.ops.read(primaryId);
		if (!prim) return;
		const diff = this.diffs.get(primaryId) ?? this.ops.identity();
		this.ops.write(
			comparisonId,
			this.policy === "free" ? prim : this.ops.applyDiff(prim, diff),
		);
	}

	handle(
		primaryId: string,
		comparisonId: string,
		sourceIsPrimary: boolean,
		eventValue: unknown,
	): void {
		if (this.policy === "free") return;
		const sourceId = sourceIsPrimary ? primaryId : comparisonId;
		const fromEvent = (eventValue ?? undefined) as T | undefined;
		const source = fromEvent ?? this.ops.read(sourceId);
		const other = this.ops.read(sourceIsPrimary ? comparisonId : primaryId);
		if (!source || !other) return;
		if (!this.ops.usable(source) || !this.ops.usable(other)) return;
		const prim = sourceIsPrimary ? source : other;
		const comp = sourceIsPrimary ? other : source;

		if (this.policy === "linked") {
			if (sourceIsPrimary) this.ops.write(comparisonId, prim);
			else this.ops.write(primaryId, comp);
			return;
		}

		// offset
		if (sourceIsPrimary) {
			const diff = this.diffs.get(primaryId) ?? this.ops.identity();
			const target = this.ops.resolve("offset", prim, diff);
			if (target) this.ops.write(comparisonId, target);
		} else {
			// the user moved the comparison side — update the stored offset, leave primary alone
			this.diffs.set(primaryId, this.ops.diff(comp, prim));
		}
	}

	clear(): void {
		this.diffs.clear();
	}
}

/**
 * Live camera + VOI coupling between the primary and comparison viewport of
 * each cell in a block. Three policies per property — see
 * {@link LinkPolicy}. The arithmetic lives in `linkMath.ts`; this class is the
 * event wiring around it.
 *
 * Axis and representation linking is *not* here: those are volume-level, one
 * controller per side, and handled by the element that owns both controllers.
 *
 * Descends from the earlier two-state `SyncManager`. The stored diff is per
 * pair, keyed by the primary viewport id.
 */
export class LinkManager {
	private readonly renderer: Renderer;
	private pairs: LinkPair[] = [];
	// Operational cache of the policy the owner set via `setPolicy` — needed to
	// process events. The canonical link state lives on the element that owns
	// this manager (it must survive `new LinkManager` across a compare toggle).
	private readonly camera: LinkChannel<CameraState>;
	private readonly voi: LinkChannel<VOIRange>;
	private suppress = false;
	private unsubscribe: (() => void)[] = [];

	constructor(renderer: Renderer) {
		this.renderer = renderer;
		this.camera = new LinkChannel<CameraState>({
			identity: identityCameraDiff,
			read: (id) => renderer.getCamera(id),
			write: (id, value) =>
				this.quietly(() => renderer.updateCamera(id, value)),
			diff: cameraDiff,
			applyDiff: applyCameraDiff,
			resolve: resolveCamera,
			usable: (c) => !!c.position,
		});
		this.voi = new LinkChannel<VOIRange>({
			identity: () => ({ ...ZERO_VOI }),
			read: (id) => renderer.getVoi(id),
			write: (id, value) =>
				this.quietly(() => renderer.updateVoi(id, value)),
			diff: voiDiff,
			applyDiff: applyVoiDiff,
			resolve: resolveVoi,
			usable: () => true,
		});
	}

	private channel(prop: "camera" | "voi"): Channel {
		return prop === "camera" ? this.camera : this.voi;
	}

	setPairs(pairs: LinkPair[]): void {
		this.detach();
		this.pairs = pairs;
		for (const pair of pairs) {
			this.camera.seed(pair.primaryViewportId);
			this.voi.seed(pair.primaryViewportId);

			for (const side of ["primary", "comparison"] as const) {
				const el =
					side === "primary" ? pair.primaryElement : pair.comparisonElement;
				const sourceIsPrimary = side === "primary";
				const changed = (prop: "camera" | "voi", value?: unknown) => {
					if (this.suppress) return;
					this.channel(prop).handle(
						pair.primaryViewportId,
						pair.comparisonViewportId,
						sourceIsPrimary,
						value,
					);
				};
				this.unsubscribe.push(
					// A camera event carries no usable state: the channel reads the
					// viewport instead. A window event carries the new range.
					this.renderer.on(el, "camera", () => changed("camera")),
					this.renderer.on(el, "voi", (d) => changed("voi", d?.range)),
				);
			}
		}
	}

	/**
	 * Switch a property's policy. Moving to `offset` captures the current live
	 * difference as the stored diff; moving to `linked` snaps the comparison
	 * side onto the primary immediately.
	 */
	setPolicy(prop: "camera" | "voi", policy: LinkPolicy): void {
		const channel = this.channel(prop);
		channel.policy = policy;
		for (const pair of this.pairs) {
			if (policy === "offset")
				channel.capture(pair.primaryViewportId, pair.comparisonViewportId);
			else if (policy === "linked")
				channel.push(pair.primaryViewportId, pair.comparisonViewportId);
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
		const channel = this.channel(prop);
		channel.policy = policy;
		for (const pair of this.pairs) {
			channel.reset(pair.primaryViewportId);
			if (policy !== "free")
				channel.push(pair.primaryViewportId, pair.comparisonViewportId);
		}
	}

	/**
	 * Zero the stored diff for a property and re-sync the comparison side onto
	 * the primary. Axis offsets are deliberately not here: they are volume-level
	 * (one controller per side) and belong to the element that owns both — see
	 * this class's doc comment.
	 */
	clearDiff(target: "camera" | "voi"): void {
		const channel = this.channel(target);
		for (const pair of this.pairs) {
			channel.reset(pair.primaryViewportId);
			channel.push(pair.primaryViewportId, pair.comparisonViewportId);
		}
	}

	/** Write to a viewport without reacting to the events that causes. */
	private quietly(write: () => void): void {
		this.suppress = true;
		try {
			write();
		} finally {
			this.suppress = false;
		}
	}

	private detach(): void {
		for (const off of this.unsubscribe) off();
		this.unsubscribe = [];
		this.pairs = [];
	}

	destroy(): void {
		this.detach();
		this.camera.clear();
		this.voi.clear();
	}
}
