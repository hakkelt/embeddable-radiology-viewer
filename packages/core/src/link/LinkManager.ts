import type { CameraState, LinkPolicy, VOIRange } from "../model/types.js";
import type { Renderer } from "../render/Renderer.js";
import {
	applyCameraDiff,
	applyVoiDiff,
	type CameraDiff,
	cameraDiff,
	invertCameraDiff,
	invertVoiDiff,
	noCameraDiff,
	voiDiff,
} from "./linkMath.js";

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
interface ChannelOps<T, D> {
	/** No difference. */
	none: () => D;
	/** The property's current value on a viewport, or undefined if unreadable. */
	read: (viewportId: string) => T | undefined;
	/** Write it back, guarded against no-op churn and re-entrant events. */
	write: (viewportId: string, value: T) => void;
	/** comparison-minus-primary. */
	diff: (comparison: T, primary: T) => D;
	/** The comparison-side value, from the primary one. */
	applyDiff: (primary: T, diff: D) => T;
	/** The same difference the other way round. */
	invert: (diff: D) => D;
	/** Reject a value too incomplete to link from (a camera with no position). */
	usable: (value: T) => boolean;
}

/** The property-agnostic surface {@link LinkManager} drives. */
interface Channel {
	policy: LinkPolicy;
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

class LinkChannel<T, D> implements Channel {
	policy: LinkPolicy = "linked";
	private readonly diffs = new Map<string, D>();

	constructor(
		private readonly ops: ChannelOps<T, D>,
		/** One difference for all cells, as they all have the same window. */
		private readonly shared = false,
	) {}

	private key(primaryId: string): string {
		return this.shared ? "" : primaryId;
	}

	capture(primaryId: string, comparisonId: string): void {
		const prim = this.ops.read(primaryId);
		const comp = this.ops.read(comparisonId);
		if (prim && comp)
			this.diffs.set(this.key(primaryId), this.ops.diff(comp, prim));
	}

	push(primaryId: string, comparisonId: string): void {
		const prim = this.ops.read(primaryId);
		if (!prim) return;
		this.ops.write(
			comparisonId,
			this.policy === "free"
				? prim
				: this.ops.applyDiff(prim, this.stored(primaryId)),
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

		const targetId = sourceIsPrimary ? comparisonId : primaryId;
		if (this.policy === "linked") {
			this.ops.write(targetId, source);
			return;
		}
		// Either side may be the one that moves; the difference stays.
		const diff = this.stored(primaryId);
		this.ops.write(
			targetId,
			this.ops.applyDiff(
				source,
				sourceIsPrimary ? diff : this.ops.invert(diff),
			),
		);
	}

	private stored(primaryId: string): D {
		return this.diffs.get(this.key(primaryId)) ?? this.ops.none();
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
	private readonly camera: LinkChannel<CameraState, CameraDiff>;
	private readonly voi: LinkChannel<VOIRange, VOIRange>;
	private suppress = false;
	private unsubscribe: (() => void)[] = [];

	constructor(renderer: Renderer) {
		this.renderer = renderer;
		this.camera = new LinkChannel<CameraState, CameraDiff>({
			none: noCameraDiff,
			read: (id) => renderer.getCamera(id),
			write: (id, value) =>
				this.quietly(() => renderer.updateCamera(id, value)),
			diff: cameraDiff,
			applyDiff: applyCameraDiff,
			invert: invertCameraDiff,
			usable: (c) => !!c.position,
		});
		this.voi = new LinkChannel<VOIRange, VOIRange>(
			{
				none: () => ({ ...ZERO_VOI }),
				read: (id) => renderer.getVoi(id),
				write: (id, value) => this.quietly(() => renderer.updateVoi(id, value)),
				diff: voiDiff,
				applyDiff: applyVoiDiff,
				invert: invertVoiDiff,
				usable: () => true,
			},
			true,
		);
	}

	private channel(prop: "camera" | "voi"): Channel {
		return prop === "camera" ? this.camera : this.voi;
	}

	/** The pairs to link, or none. Differences stay, for when a cell comes back. */
	setPairs(pairs: LinkPair[]): void {
		this.detach();
		this.pairs = pairs;
		for (const pair of pairs) {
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
	 * Set the policy of pairs that were just set, and put the comparison side
	 * where it says: with no difference at first, later with the one kept.
	 */
	initPolicy(prop: "camera" | "voi", policy: LinkPolicy): void {
		const channel = this.channel(prop);
		channel.policy = policy;
		if (policy !== "free") this.pushAll(channel);
	}

	/**
	 * Forget the differences in a property and put the comparison side onto the
	 * primary, linked or not. Axis offsets are deliberately not here: they are
	 * volume-level (one controller per side) and belong to the element that owns
	 * both — see this class's doc comment.
	 */
	clearDiff(target: "camera" | "voi"): void {
		const channel = this.channel(target);
		channel.clear();
		this.pushAll(channel);
	}

	/** Give the comparison side a window of its own, and keep the difference. */
	setComparisonVoi(range: VOIRange): void {
		if (this.voi.policy === "linked") return;
		this.quietly(() => {
			for (const pair of this.pairs)
				this.renderer.updateVoi(pair.comparisonViewportId, range);
		});
		for (const pair of this.pairs)
			this.voi.capture(pair.primaryViewportId, pair.comparisonViewportId);
	}

	private pushAll(channel: Channel): void {
		for (const pair of this.pairs)
			channel.push(pair.primaryViewportId, pair.comparisonViewportId);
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
