export interface Dims {
	x: number;
	y: number;
	z: number;
}

/**
 * A deterministic, anatomy-shaped scalar field: three nested ellipsoids plus a
 * coordinate ramp, so a stride mistake or a wrong slice is visible by eye.
 * `phase` shifts the structure, which is how frames of a 4D series differ.
 */
function scalarSlice(
	dims: Dims,
	z: number,
	phase = 0,
	out?: Uint16Array,
): Uint16Array {
	const buf = out ?? new Uint16Array(dims.x * dims.y);
	const cz = (z / Math.max(1, dims.z - 1)) * 2 - 1;
	for (let y = 0; y < dims.y; y++) {
		const cy = (y / (dims.y - 1)) * 2 - 1;
		for (let x = 0; x < dims.x; x++) {
			const cx = (x / (dims.x - 1)) * 2 - 1;
			const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
			const wobble = 0.12 * Math.sin(phase + 4 * Math.atan2(cy, cx));
			let v = 0;
			if (r < 0.35 + wobble) v = 1400;
			else if (r < 0.6) v = 900;
			else if (r < 0.85) v = 400;
			v += Math.round(120 * cx * cx + 60 * (z / Math.max(1, dims.z)));
			buf[y * dims.x + x] = v;
		}
	}
	return buf;
}

export function scalarVolume(dims: Dims, phase = 0): Uint16Array {
	const out = new Uint16Array(dims.x * dims.y * dims.z);
	const slice = new Uint16Array(dims.x * dims.y);
	for (let z = 0; z < dims.z; z++) {
		scalarSlice(dims, z, phase, slice);
		out.set(slice, z * dims.x * dims.y);
	}
	return out;
}
