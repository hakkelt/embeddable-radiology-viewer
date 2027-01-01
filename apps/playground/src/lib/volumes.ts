import {
	type InlineSource,
	inlineSourceFromTyped,
	type RealTypedArray,
	type VolumeMeta,
} from "@kvaderjs/core";

/**
 * The named fixture volumes the example pages and e2e specs share.
 *
 * One definition, used by both the example pages and the Playwright specs, so a
 * fixture drift breaks both at once. Arrays are generated at load time —
 * nothing binary is committed.
 *
 * Layout rule everywhere below: x fastest, then y, z, then the extra dims in
 * declared order (`@kvaderjs/core` model/group).
 */
export type FixtureName =
	| "ct"
	| "ct-aniso"
	| "ct-oblique"
	| "ct-minimal"
	| "stride"
	| "stride-nd"
	| "stride-oblique"
	| "dyn-rescaled"
	| "dyn"
	| "dyn-long"
	| "echo-3"
	| "echo-8"
	| "cplx"
	| "cplx-nd"
	| "phase-ramp"
	| "twelve"
	| "dup-time";

export interface Fixture {
	meta: VolumeMeta;
	data: RealTypedArray | Float32Array;
}

// ─── Shared field ───────────────────────────────────────────────────────────

/**
 * Three nested ellipsoids plus a coordinate ramp: a stride mistake or a wrong
 * slice is visible by eye and by pixel hash. `phase` rotates the structure,
 * which is how the frames of a 4D series differ.
 */
function ellipsoidValue(
	x: number,
	y: number,
	z: number,
	dx: number,
	dy: number,
	dz: number,
	phase: number,
): number {
	const cx = (x / Math.max(1, dx - 1)) * 2 - 1;
	const cy = (y / Math.max(1, dy - 1)) * 2 - 1;
	const cz = (z / Math.max(1, dz - 1)) * 2 - 1;
	const r = Math.sqrt(cx * cx + cy * cy + cz * cz);
	const wobble = 0.12 * Math.sin(phase + 4 * Math.atan2(cy, cx));
	let v = 0;
	if (r < 0.35 + wobble) v = 1400;
	else if (r < 0.6) v = 900;
	else if (r < 0.85) v = 400;
	return v + Math.round(120 * cx * cx + 60 * (z / Math.max(1, dz)));
}

function fillScalar(
	out: RealTypedArray | Float32Array,
	dx: number,
	dy: number,
	dz: number,
	groups: number,
	phaseOfGroup: (g: number) => number,
): void {
	const perVolume = dx * dy * dz;
	for (let g = 0; g < groups; g++) {
		const phase = phaseOfGroup(g);
		const base = g * perVolume;
		for (let z = 0; z < dz; z++) {
			for (let y = 0; y < dy; y++) {
				const row = base + z * dx * dy + y * dx;
				for (let x = 0; x < dx; x++) {
					out[row + x] = ellipsoidValue(x, y, z, dx, dy, dz, phase);
				}
			}
		}
	}
}

/** Interleaved [re, im, …] — complex is a dtype, never an axis. */
function fillComplex(
	out: Float32Array,
	dx: number,
	dy: number,
	dz: number,
	groups: number,
	phaseOfGroup: (g: number) => number,
): void {
	const perVolume = dx * dy * dz;
	for (let g = 0; g < groups; g++) {
		const gp = phaseOfGroup(g);
		for (let z = 0; z < dz; z++) {
			for (let y = 0; y < dy; y++) {
				for (let x = 0; x < dx; x++) {
					const i = g * perVolume + z * dx * dy + y * dx + x;
					const m = ellipsoidValue(x, y, z, dx, dy, dz, gp) / 1400;
					const ph = (x / dx) * 2 * Math.PI - Math.PI + gp;
					out[2 * i] = m * Math.cos(ph);
					out[2 * i + 1] = m * Math.sin(ph);
				}
			}
		}
	}
}

const MAG_RANGE = { magnitude: { lower: 0, upper: 1600 } };
const COMPLEX_RANGES = {
	magnitude: { lower: 0, upper: 1.2 },
	real: { lower: -1.2, upper: 1.2 },
	imaginary: { lower: -1.2, upper: 1.2 },
	phase: { lower: -Math.PI, upper: Math.PI },
	logMagnitude: { lower: -6, upper: 0.2 },
};

// ─── Fixtures ───────────────────────────────────────────────────────────────

function ct(): Fixture {
	const [dx, dy, dz] = [96, 96, 64];
	const data = new Uint16Array(dx * dy * dz);
	fillScalar(data, dx, dy, dz, 1, () => 0);
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			origin: [0, 0, 0],
			extra: [],
			dtype: "uint16",
			valueRanges: MAG_RANGE,
		},
		data,
	};
}

/** Same field with only the four required meta fields: the rest is optional. */
function ctMinimal(): Fixture {
	const full = ct();
	return {
		meta: {
			dims: full.meta.dims,
			spacing: full.meta.spacing,
			extra: [],
			dtype: "uint16",
			valueRanges: MAG_RANGE,
		},
		data: full.data,
	};
}

/** Non-unit spacing plus a rescale — the aspect-ratio and mm-readout subject. */
function ctAniso(): Fixture {
	const [dx, dy, dz] = [96, 96, 32];
	const data = new Int16Array(dx * dy * dz);
	fillScalar(data, dx, dy, dz, 1, () => 0);
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [0.8, 0.8, 3.0],
			origin: [0, 0, 0],
			extra: [],
			dtype: "int16",
			slope: 1,
			intercept: -1024,
			valueRanges: { magnitude: { lower: -1024, upper: 576 } },
		},
		data,
	};
}

/** Non-identity direction cosines (30° about z) and a non-zero origin. */
function ctOblique(): Fixture {
	const n = 64;
	const data = new Int16Array(n * n * n);
	fillScalar(data, n, n, n, 1, () => 0);
	const c = Math.cos(Math.PI / 6);
	const s = Math.sin(Math.PI / 6);
	return {
		meta: {
			dims: [n, n, n],
			spacing: [1, 1, 1],
			origin: [12, -34, 5],
			direction: [c, -s, 0, s, c, 0, 0, 0, 1],
			extra: [],
			dtype: "int16",
			valueRanges: MAG_RANGE,
		},
		data,
	};
}

/**
 * Voxel value encodes its own coordinate, so a probe readout decodes to (x,y,z).
 *
 * The plan's `x + 100y + 10000z` overflows uint16 at z=7, so the z stride is
 * 1000 here: still uniquely decodable (max 8115), still uint16 as specified.
 */
function stride(): Fixture {
	const [dx, dy, dz] = [16, 12, 8];
	const data = new Uint16Array(dx * dy * dz);
	for (let z = 0; z < dz; z++)
		for (let y = 0; y < dy; y++)
			for (let x = 0; x < dx; x++)
				data[z * dx * dy + y * dx + x] = x + 100 * y + 1000 * z;
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: [],
			dtype: "uint16",
			valueRanges: { magnitude: { lower: 0, upper: 8115 } },
		},
		data,
	};
}

/** The same trick over five axes — asserts the extra-axis strides too. */
function strideNd(): Fixture {
	const [dx, dy, dz] = [8, 8, 4];
	const [echo, channel] = [3, 2];
	const perVolume = dx * dy * dz;
	const data = new Float32Array(perVolume * echo * channel);
	for (let c = 0; c < channel; c++)
		for (let e = 0; e < echo; e++)
			for (let z = 0; z < dz; z++)
				for (let y = 0; y < dy; y++)
					for (let x = 0; x < dx; x++) {
						const g = c * echo + e; // extra dims in declared order, echo fastest
						data[g * perVolume + z * dx * dy + y * dx + x] =
							x + 10 * y + 100 * z + 1000 * e + 10000 * c;
					}
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: [
				{ name: "echo", size: echo },
				{ name: "channel", size: channel },
			],
			dtype: "float32",
			valueRanges: { magnitude: { lower: 0, upper: 20000 } },
		},
		data,
	};
}

function dynamic(frames: number, name = "time"): Fixture {
	const [dx, dy, dz] = [64, 64, 32];
	const data = new Uint16Array(dx * dy * dz * frames);
	fillScalar(data, dx, dy, dz, frames, (g) => (g / frames) * 2 * Math.PI);
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: [{ name, size: frames, unit: name === "time" ? "s" : undefined }],
			dtype: "uint16",
			valueRanges: MAG_RANGE,
		},
		data,
	};
}

function cplx(): Fixture {
	const [dx, dy, dz] = [96, 96, 48];
	const data = new Float32Array(dx * dy * dz * 2);
	fillComplex(data, dx, dy, dz, 1, () => 0);
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: [],
			dtype: "complex64",
			valueRanges: COMPLEX_RANGES,
		},
		data,
	};
}

/**
 * The motivating case: complex, two extra axes, 192 groups. Kept at 48×48×24 so
 * the whole hypervolume is ~85 MB of Float32 rather than a page-killing GB.
 */
function cplxNd(): Fixture {
	const [dx, dy, dz] = [48, 48, 24];
	const [echo, channel] = [6, 32];
	const groups = echo * channel;
	const data = new Float32Array(dx * dy * dz * groups * 2);
	fillComplex(data, dx, dy, dz, groups, (g) => (g / groups) * 2 * Math.PI);
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: [
				{
					name: "echo",
					size: echo,
					unit: "ms",
					labels: ["10", "20", "30", "40", "50", "60"],
				},
				{ name: "channel", size: channel },
			],
			dtype: "complex64",
			valueRanges: COMPLEX_RANGES,
		},
		data,
	};
}

/** Phase sweeps −π→π across x: the cyclic-colormap / wrap-seam subject. */
function phaseRamp(): Fixture {
	const n = 64;
	const data = new Float32Array(n * n * n * 2);
	for (let z = 0; z < n; z++)
		for (let y = 0; y < n; y++)
			for (let x = 0; x < n; x++) {
				const i = z * n * n + y * n + x;
				const ph = (x / (n - 1)) * 2 * Math.PI - Math.PI;
				data[2 * i] = Math.cos(ph);
				data[2 * i + 1] = Math.sin(ph);
			}
	return {
		meta: {
			dims: [n, n, n],
			spacing: [1, 1, 1],
			extra: [],
			dtype: "complex64",
			valueRanges: COMPLEX_RANGES,
		},
		data,
	};
}

/**
 * Twelve extra axes — the toolbar-overflow subject. Spatial dims are
 * 8×8×4 rather than the plan's 32×32×16: 2¹² groups of the larger volume is
 * 134 MB, and this fixture exists to stress the toolbar, not the renderer.
 */
function twelve(): Fixture {
	const [dx, dy, dz] = [8, 8, 4];
	const axes = 12;
	const groups = 2 ** axes;
	const data = new Uint8Array(dx * dy * dz * groups);
	for (let g = 0; g < groups; g++) {
		const base = g * dx * dy * dz;
		for (let i = 0; i < dx * dy * dz; i++) data[base + i] = (g + i) % 256;
	}
	return {
		meta: {
			dims: [dx, dy, dz],
			spacing: [1, 1, 1],
			extra: Array.from({ length: axes }, (_, i) => ({
				name: `axis${i + 1}`,
				size: 2,
			})),
			dtype: "uint8",
			valueRanges: { magnitude: { lower: 0, upper: 255 } },
		},
		data,
	};
}

/** Two axes named `time` (differing case): first arms the player, second is a selector. */
function dupTime(): Fixture {
	const n = 32;
	const groups = 16;
	const data = new Uint16Array(n * n * n * groups);
	fillScalar(data, n, n, n, groups, (g) => (g / groups) * 2 * Math.PI);
	return {
		meta: {
			dims: [n, n, n],
			spacing: [1, 1, 1],
			extra: [
				{ name: "time", size: 4 },
				{ name: "Time", size: 4 },
			],
			dtype: "uint16",
			valueRanges: MAG_RANGE,
		},
		data,
	};
}

/** `stride`, turned 30° about z: tells a matrix from its transpose. */
function strideOblique(): Fixture {
	const f = stride();
	return { ...f, meta: { ...f.meta, direction: ctOblique().meta.direction } };
}

/** An extra axis and a rescale together: the two take different paths. */
function dynRescaled(): Fixture {
	const f = dynamic(2);
	return {
		...f,
		meta: {
			...f.meta,
			slope: 0.5,
			intercept: -200,
			valueRanges: { magnitude: { lower: -200, upper: 600 } },
		},
	};
}

const BUILDERS: Record<FixtureName, () => Fixture> = {
	ct,
	"ct-aniso": ctAniso,
	"ct-oblique": ctOblique,
	"ct-minimal": ctMinimal,
	stride,
	"stride-nd": strideNd,
	"stride-oblique": strideOblique,
	"dyn-rescaled": dynRescaled,
	dyn: () => dynamic(8),
	"dyn-long": () => dynamic(64),
	"echo-3": () => dynamic(3, "echo"),
	"echo-8": () => dynamic(8, "echo"),
	cplx,
	"cplx-nd": cplxNd,
	"phase-ramp": phaseRamp,
	twelve,
	"dup-time": dupTime,
};

export function isFixtureName(name: string): name is FixtureName {
	return name in BUILDERS;
}

const cache = new Map<FixtureName, Fixture>();

/** Built once per page: two viewers on one fixture share the array. */
export function fixture(name: FixtureName): Fixture {
	let f = cache.get(name);
	if (!f) {
		f = BUILDERS[name]();
		cache.set(name, f);
	}
	return f;
}

export function fixtureSource(name: FixtureName): InlineSource {
	const f = fixture(name);
	return inlineSourceFromTyped(f.meta, f.data);
}
