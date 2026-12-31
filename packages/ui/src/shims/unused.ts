/**
 * Stands in for the parts of cornerstone and vtk.js that the viewer never
 * reaches. `vite.widget.config.ts` lists what is replaced and why. The bundle is
 * copied into every exported notebook, so each one is worth leaving out; the
 * errors are there to name the cause if that assumption ever stops holding.
 */
function missing(name: string): never {
	throw new Error(`${name} is not included in the kvader notebook bundle`);
}

/** `@cornerstonejs/tools` compute worker. */
export function registerComputeWorker(): never {
	return missing("cornerstone's compute worker");
}

/** `xmlbuilder2`. */
export function create(): never {
	return missing("xmlbuilder2");
}
