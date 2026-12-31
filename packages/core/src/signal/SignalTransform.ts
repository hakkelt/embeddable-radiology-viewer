import type { Representation } from "../model/types.js";

/**
 * Per-sample display transform of one complex 3D volume. `samples` is
 * interleaved [re, im, re, im, ...]; the output has half its length. This is
 * the whole of SignalTransform: no reduction, no combination, nothing that
 * looks across an axis.
 */
export function project(
	samples: Float32Array,
	repr: Representation,
	out?: Float32Array,
): Float32Array {
	const n = samples.length >> 1;
	const dst = out ?? new Float32Array(n);
	switch (repr) {
		case "real":
			for (let i = 0; i < n; i++) dst[i] = samples[2 * i];
			break;
		case "imaginary":
			for (let i = 0; i < n; i++) dst[i] = samples[2 * i + 1];
			break;
		case "magnitude":
			for (let i = 0; i < n; i++) {
				const re = samples[2 * i];
				const im = samples[2 * i + 1];
				dst[i] = Math.sqrt(re * re + im * im);
			}
			break;
		case "logMagnitude":
			for (let i = 0; i < n; i++) {
				const re = samples[2 * i];
				const im = samples[2 * i + 1];
				dst[i] = Math.log1p(Math.sqrt(re * re + im * im));
			}
			break;
		case "phase":
			for (let i = 0; i < n; i++)
				dst[i] = Math.atan2(samples[2 * i + 1], samples[2 * i]);
			break;
		default: {
			const exhaustive: never = repr;
			throw new Error(`Unknown representation: ${exhaustive as string}`);
		}
	}
	return dst;
}

/** Stored values to displayed ones. Returns `samples` itself when there is nothing to do. */
export function rescale<T extends ArrayLike<number>>(
	samples: T,
	slope = 1,
	intercept = 0,
): T | Float32Array {
	const scale = slope || 1; // 0 means "not set", as in NIfTI
	if (scale === 1 && intercept === 0) return samples;
	const out = new Float32Array(samples.length);
	for (let i = 0; i < out.length; i++) out[i] = samples[i] * scale + intercept;
	return out;
}

/**
 * Quantize interleaved complex samples for transport with a *shared* scale
 * across re and im. Quantizing magnitude and phase independently instead
 * makes the reconstruction error anisotropic in the complex plane — this
 * keeps it isotropic.
 */
export function quantizeComplex(samples: Float32Array): {
	data: Int16Array;
	scale: number;
} {
	let max = 0;
	for (let i = 0; i < samples.length; i++) {
		const abs = Math.abs(samples[i]);
		if (abs > max) max = abs;
	}
	const scale = max > 0 ? max / 32767 : 1;
	const data = new Int16Array(samples.length);
	for (let i = 0; i < samples.length; i++)
		data[i] = Math.round(samples[i] / scale);
	return { data, scale };
}

export function dequantizeComplex(
	data: Int16Array,
	scale: number,
	out?: Float32Array,
): Float32Array {
	const dst = out ?? new Float32Array(data.length);
	for (let i = 0; i < data.length; i++) dst[i] = data[i] * scale;
	return dst;
}
