import {
	type LinkPolicy,
	type Links,
	linkableAxes,
	type VolumeMeta,
} from "@kvaderjs/core";

export interface AxisLinkRow {
	name: string;
	/** false when the axis exists on only one side — the policy is forced to `free`. */
	linkable: boolean;
	policy: LinkPolicy;
}

export interface ComparePlan {
	axes: AxisLinkRow[];
}

const THREE_STATE: LinkPolicy[] = ["linked", "free", "offset"];

/**
 * Next policy in the linked -> free -> offset -> linked cycle. `offset` comes
 * right after `free`, so that it keeps the difference just set there.
 */
export function cyclePolicy(current: LinkPolicy): LinkPolicy {
	return THREE_STATE[(THREE_STATE.indexOf(current) + 1) % THREE_STATE.length];
}

/**
 * Camera/voi lock toggle: two operational states, `free` (unlocked —
 * independent) <-> `offset` (locked — maintains the diff captured at the
 * moment of locking, zero by default). A `linked` value restored from older
 * saved state collapses to `offset` on the first toggle.
 */
export function toggleLockPolicy(current: LinkPolicy): LinkPolicy {
	return current === "free" ? "offset" : "free";
}

/** One row per extra axis across both volumes, in primary-then-comparison declared order. */
export function planCompare(
	primary: Pick<VolumeMeta, "extra">,
	comparison: Pick<VolumeMeta, "extra">,
	links: Links,
): ComparePlan {
	const common = new Set(linkableAxes(primary, comparison));
	const seen = new Set<string>();
	const axes: AxisLinkRow[] = [];
	for (const dim of [...primary.extra, ...comparison.extra]) {
		if (seen.has(dim.name)) continue;
		seen.add(dim.name);
		axes.push({
			name: dim.name,
			linkable: common.has(dim.name),
			policy:
				links.axes[dim.name] ?? (common.has(dim.name) ? "linked" : "free"),
		});
	}
	return { axes };
}
