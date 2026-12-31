import {
	cache as csCache,
	Enums,
	imageLoader,
	metaData,
	StreamingDynamicImageVolume,
	utilities,
	volumeLoader,
} from "@cornerstonejs/core";
import type {
	Point3 as CsPoint3,
	IImage,
	Mat3,
	Metadata,
} from "@cornerstonejs/core/types";
import {
	DEFAULT_DIRECTION,
	type Representation,
	type VOIRange,
	type VolumeMeta,
} from "../model/types.js";

/** Real samples, one per voxel, x fastest. */
export type Samples = Uint8Array | Int16Array | Uint16Array | Float32Array;

const FRAME_OF_REFERENCE = "kvader_FOR";
const FALLBACK_RANGE: VOIRange = { lower: 0, upper: 1600 };

function buildMetadata(meta: VolumeMeta): Metadata {
	const range =
		meta.valueRanges.magnitude ?? meta.valueRanges.real ?? FALLBACK_RANGE;
	return {
		BitsAllocated: 16,
		BitsStored: 16,
		SamplesPerPixel: 1,
		HighBit: 15,
		PhotometricInterpretation: "MONOCHROME2",
		PixelRepresentation: 0,
		Modality: "OT",
		ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
		PixelSpacing: [meta.spacing[1], meta.spacing[0]],
		FrameOfReferenceUID: FRAME_OF_REFERENCE,
		Columns: meta.dims[0],
		Rows: meta.dims[1],
		voiLut: [
			{
				windowWidth: range.upper - range.lower,
				windowCenter: (range.upper + range.lower) / 2,
			},
		],
		VOILUTFunction: "LINEAR",
	} as unknown as Metadata;
}

function placement(meta: VolumeMeta) {
	const m = meta.direction ?? DEFAULT_DIRECTION;
	return {
		origin: (meta.origin ?? [0, 0, 0]) as unknown as CsPoint3,
		// cornerstone wants the three axis vectors one after the other; those are
		// the columns of our row-major matrix.
		direction: [0, 3, 6, 1, 4, 7, 2, 5, 8].map((i) => m[i]) as unknown as Mat3,
	};
}

function dataTypeName(samples: Samples): string {
	if (samples instanceof Uint8Array) return "Uint8Array";
	if (samples instanceof Int16Array) return "Int16Array";
	if (samples instanceof Uint16Array) return "Uint16Array";
	return "Float32Array";
}

export function removeVolume(volumeId: string): void {
	try {
		csCache.removeVolumeLoadObject(volumeId);
	} catch {
		// already gone
	}
}

/**
 * Upload the volume again at the next draw. Slices that arrived before a
 * viewport showed the volume would otherwise stay black.
 */
export function refreshVolume(volumeId: string): void {
	csCache.getVolume(volumeId)?.invalidate();
}

/** One 3D volume from samples in memory, decimated by `2**level`. */
export function createStaticVolume(
	volumeId: string,
	meta: VolumeMeta,
	samples: Samples,
	level: number,
): void {
	const step = 2 ** level;
	const volume = volumeLoader.createLocalVolume(volumeId, {
		scalarData: samples as never,
		metadata: buildMetadata(meta),
		dimensions: meta.dims.map((d) => Math.ceil(d / step)) as CsPoint3,
		spacing: meta.spacing.map((s) => s * step) as CsPoint3,
		...placement(meta),
	});
	// The pixels are already here, so no image ever "loads" and nothing marks
	// the streaming texture's frames dirty — the volume renders black until
	// something does. `invalidate()` marks every frame updated, which is what
	// the streaming path gets for free as slices arrive.
	volume.invalidate();
}

export interface DynamicVolume {
	readonly volumeId: string;
	/** Show another group. Issues no requests when its slices are resident. */
	setGroup(group: number): void;
}

/**
 * cornerstone finds the slice of an image by dividing by the number of groups
 * instead of the number of slices. It then takes most slices for missing, and
 * warns of low fidelity.
 */
class SeriesVolume extends StreamingDynamicImageVolume {
	protected override imageIdIndexToFrameIndex(index: number): number {
		return index % this.dimensions[2];
	}
}

/**
 * Volumes with extra axes: one `StreamingDynamicImageVolume` whose
 * `dimensionGroupNumber` (1-based) walks every extra-dim combination, flattened
 * per model/group.ts. cornerstone has no 4D counterpart of `createLocalVolume`,
 * so the data is served to it as a registered image loader over synthetic
 * per-slice image ids.
 */
export class DynamicVolumeLoader {
	/** The group a volume starts at, read when cornerstone calls the volume loader. */
	private initialGroup = 0;

	constructor(
		/** Unique per loader: cornerstone's registry is global. */
		private readonly scheme: string,
		private readonly meta: VolumeMeta,
		private readonly groups: number,
		private readonly loadSlice: (
			group: number,
			z: number,
			repr: Representation,
		) => Promise<Samples>,
	) {
		// Without a window for its slices, cornerstone fetches the one in the middle
		// of the whole series to guess it, and shows nothing until that arrives.
		// The guess is never used: `Block` sets the window from `valueRanges`.
		metaData.addProvider((type: string, imageId: string) =>
			type === Enums.MetadataModules.VOI_LUT && imageId.startsWith(`${scheme}:`)
				? { windowCenter: 0.5, windowWidth: 1 }
				: undefined,
		);
		imageLoader.registerImageLoader(scheme, ((imageId: string) => ({
			promise: this.loadImage(imageId),
			cancelFn: () => undefined,
			decache: () => undefined,
		})) as never);
		volumeLoader.registerVolumeLoader(scheme, ((
			volumeId: string,
			options: { imageIdGroups: string[][] },
		) => {
			const volume = this.createVolume(volumeId, options.imageIdGroups);
			return {
				promise: Promise.resolve(volume),
				decache: () => volume.destroy?.(),
				cancel: () =>
					(
						volume as unknown as { cancelLoading?: () => void }
					).cancelLoading?.(),
			};
		}) as never);
	}

	/** Build the volume for one representation, starting at `group`. */
	async build(repr: Representation, group: number): Promise<DynamicVolume> {
		// cornerstone picks the volume loader by the part of the id before the first
		// ':'. Without the scheme it silently falls back to its default loader.
		const volumeId = `${this.scheme}:${repr}`;
		const imageIdGroups = Array.from({ length: this.groups }, (_, g) =>
			Array.from({ length: this.meta.dims[2] }, (_, z) =>
				this.imageId(g, z, repr),
			),
		);
		this.initialGroup = group;
		const volume = (await volumeLoader.createAndCacheVolume(volumeId, {
			imageIdGroups,
		} as never)) as unknown as {
			dimensionGroupNumber: number;
			load: () => void;
			getImageLoadRequests: (priority: number) => unknown[];
			markDimensionGroupAsLoaded: (group: number) => void;
			invalidateVolume: (render: boolean) => void;
		};
		const setGroup = (g: number) => {
			volume.dimensionGroupNumber = g + 1; // 1-based
		};
		setGroup(group);
		// cornerstone lists the displayed group first and then queues the list
		// backwards, so the picture on screen would be the last to arrive.
		const inOrder = volume.getImageLoadRequests;
		volume.getImageLoadRequests = (priority) => inOrder(priority).reverse();
		// It also redraws only once per 2% of all slices, which in a long series is
		// more than the displayed group has: draw that one as soon as it is complete.
		const markLoaded = volume.markDimensionGroupAsLoaded.bind(volume);
		volume.markDimensionGroupAsLoaded = (g) => {
			markLoaded(g);
			if (g === volume.dimensionGroupNumber) volume.invalidateVolume(true);
		};
		volume.load();
		return { volumeId, setGroup };
	}

	private imageId(group: number, z: number, repr: Representation): string {
		return `${this.scheme}:g${group}/s${z}/r${repr}`;
	}

	private async loadImage(imageId: string): Promise<IImage> {
		const m = /^.+:g(\d+)\/s(\d+)\/r(\w+)$/.exec(imageId);
		if (!m) throw new Error(`Unparseable kvader imageId: ${imageId}`);
		const repr = m[3] as Representation;
		const samples = await this.loadSlice(Number(m[1]), Number(m[2]), repr);

		const [x, y] = this.meta.dims;
		const voxelManager = utilities.VoxelManager.createImageVoxelManager({
			width: x,
			height: y,
			numberOfComponents: 1,
			scalarData: samples as never,
			id: imageId,
		});
		const range = this.meta.valueRanges[repr] ?? FALLBACK_RANGE;
		return {
			imageId,
			// Already applied to the samples.
			intercept: 0,
			slope: 1,
			windowCenter: (range.upper + range.lower) / 2,
			windowWidth: range.upper - range.lower,
			color: false,
			numberOfComponents: 1,
			dataType: dataTypeName(samples),
			minPixelValue: range.lower,
			maxPixelValue: range.upper,
			rows: y,
			columns: x,
			height: y,
			width: x,
			columnPixelSpacing: this.meta.spacing[0],
			rowPixelSpacing: this.meta.spacing[1],
			FrameOfReferenceUID: FRAME_OF_REFERENCE,
			invert: false,
			getPixelData: () => voxelManager.getScalarData(),
			voxelManager,
			sizeInBytes: samples.byteLength,
			imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
		} as unknown as IImage;
	}

	private createVolume(
		volumeId: string,
		imageIdGroups: string[][],
	): SeriesVolume {
		const [x, y, z] = this.meta.dims;
		const dimensions = this.meta.dims as unknown as CsPoint3;
		const imageIds = imageIdGroups.flat();
		const voxelManager =
			utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
				dimensions,
				imageIdGroups,
				dimensionGroupNumber: this.initialGroup + 1,
				numberOfComponents: 1,
			});
		return new SeriesVolume(
			{
				volumeId,
				metadata: buildMetadata(this.meta),
				dimensions,
				spacing: this.meta.spacing as unknown as CsPoint3,
				...placement(this.meta),
				sizeInBytes: x * y * z * 4,
				imageIds,
				imageIdGroups,
				splittingTag: "KvaderExtraDims",
				voxelManager,
				numberOfComponents: 1,
				dataType: "Float32Array",
			} as never,
			{
				imageIds,
				loadStatus: {
					loaded: false,
					loading: false,
					cancelled: false,
					cachedFrames: [],
					callbacks: [],
				},
			} as never,
		);
	}
}
