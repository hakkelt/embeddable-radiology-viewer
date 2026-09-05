/**
 * The projection-cost spike's worker contract. The transform itself lives in
 * `@volview/core` (`SignalTransform.project`) — re-exported here rather than
 * re-implemented so the spike measures the shipped code, not a copy of it.
 */
import type { Representation } from "@volview/core";

export { project, REPRESENTATIONS } from "@volview/core";
export type { Representation };

export interface ProjectRequest {
	id: number;
	repr: Representation;
	samples: ArrayBuffer;
}

export interface ProjectResponse {
	id: number;
	repr: Representation;
	result: ArrayBuffer;
	workerMs: number;
}
