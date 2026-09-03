import {
  Enums,
  imageLoader,
  utilities,
  volumeLoader,
  StreamingDynamicImageVolume,
} from '@cornerstonejs/core';
import type { IImage, IImageVolume, Mat3, Point3 } from '@cornerstonejs/core/types';
import { type Dims, IDENTITY_DIRECTION, point3, scalarSlice } from './synthetic';
import { volumeMetadata } from './localVolume';

export const SYNTH_SCHEME = 'synth';
export const SYNTH_DYNAMIC_SCHEME = 'synthdyn';

export interface RequestLogEntry {
  imageId: string;
  group: number;
  z: number;
  startedAt: number;
  settledAt?: number;
  outcome?: 'loaded' | 'aborted';
}

/** Every slice request the loader saw, in the order the pool released it. */
export const requestLog: RequestLogEntry[] = [];

// Exposed for the headless runner, which needs to see the queue when a spike stalls.
(globalThis as unknown as Record<string, unknown>).__synth = { requestLog };

let loaderDelayMs = 0;
let registered = false;

export function setLoaderDelay(ms: number): void {
  loaderDelayMs = ms;
}

export function clearRequestLog(): void {
  requestLog.length = 0;
}

interface SliceSpec {
  dims: Dims;
  group: number;
  z: number;
}

/** synth:x-y-z/g<group>/s<slice> */
export function synthImageId(dims: Dims, group: number, z: number): string {
  return `${SYNTH_SCHEME}:${dims.x}-${dims.y}-${dims.z}/g${group}/s${z}`;
}

function parseSynthImageId(imageId: string): SliceSpec {
  const m = /^synth:(\d+)-(\d+)-(\d+)\/g(\d+)\/s(\d+)$/.exec(imageId);
  if (!m) throw new Error(`unparseable synth imageId: ${imageId}`);
  return {
    dims: { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) },
    group: Number(m[4]),
    z: Number(m[5]),
  };
}

function buildImage(imageId: string): IImage {
  const { dims, group, z } = parseSynthImageId(imageId);
  const scalarData = scalarSlice(dims, z, (group / 8) * Math.PI * 2);
  const voxelManager = utilities.VoxelManager.createImageVoxelManager({
    width: dims.x,
    height: dims.y,
    numberOfComponents: 1,
    scalarData,
    id: imageId,
  });
  let min = scalarData[0];
  let max = scalarData[0];
  for (const v of scalarData) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return {
    imageId,
    intercept: 0,
    slope: 1,
    windowCenter: 700,
    windowWidth: 1600,
    color: false,
    numberOfComponents: 1,
    dataType: 'Uint16Array',
    minPixelValue: min,
    maxPixelValue: max,
    rows: dims.y,
    columns: dims.x,
    height: dims.y,
    width: dims.x,
    columnPixelSpacing: 1,
    rowPixelSpacing: 1,
    FrameOfReferenceUID: 'SPIKE_FOR',
    invert: false,
    getPixelData: () => voxelManager.getScalarData(),
    voxelManager,
    sizeInBytes: scalarData.byteLength,
    imageQualityStatus: Enums.ImageQualityStatus.FULL_RESOLUTION,
  } as unknown as IImage;
}

/**
 * A slice loader with a controllable delay. It is what makes the request order
 * observable: without a delay everything resolves in the same microtask and the
 * pool never has a queue to prioritize.
 */
export function registerSynthLoaders(): void {
  if (registered) return;
  registered = true;

  imageLoader.registerImageLoader(SYNTH_SCHEME, ((imageId: string) => {
    const entry: RequestLogEntry = {
      imageId,
      ...(({ group, z }) => ({ group, z }))(parseSynthImageId(imageId)),
      startedAt: performance.now(),
    };
    requestLog.push(entry);

    let cancelled = false;
    const promise = new Promise<IImage>((resolve, reject) => {
      const finish = () => {
        if (cancelled) {
          entry.outcome = 'aborted';
          entry.settledAt = performance.now();
          reject(new Error(`aborted: ${imageId}`));
          return;
        }
        entry.outcome = 'loaded';
        entry.settledAt = performance.now();
        resolve(buildImage(imageId));
      };
      if (loaderDelayMs > 0) setTimeout(finish, loaderDelayMs);
      else queueMicrotask(finish);
    });

    return {
      promise,
      cancelFn: () => {
        cancelled = true;
      },
      decache: () => undefined,
    };
  }) as never);

  // A 4D volume without DICOM: the groups are given, not sniffed from tags.
  volumeLoader.registerVolumeLoader(SYNTH_DYNAMIC_SCHEME, ((
    volumeId: string,
    options: { imageIdGroups: string[][]; dims: Dims; spacing?: Point3 }
  ) => {
    const { imageIdGroups, dims } = options;
    const spacing = options.spacing ?? ([1, 1, 1] as Point3);
    const flat = imageIdGroups.flat();
    const voxelManager = utilities.VoxelManager.createScalarDynamicVolumeVoxelManager({
      dimensions: point3(dims),
      imageIdGroups,
      dimensionGroupNumber: 1,
      numberOfComponents: 1,
    });
    const volume = new StreamingDynamicImageVolume(
      {
        volumeId,
        metadata: volumeMetadata(dims, spacing),
        dimensions: point3(dims),
        spacing,
        origin: [0, 0, 0],
        direction: [...IDENTITY_DIRECTION] as unknown as Mat3,
        sizeInBytes: dims.x * dims.y * dims.z * 2,
        imageIds: flat,
        imageIdGroups,
        splittingTag: 'SpikeGroup',
        voxelManager,
        numberOfComponents: 1,
        dataType: 'Uint16Array',
      } as never,
      {
        imageIds: flat,
        loadStatus: {
          loaded: false,
          loading: false,
          cancelled: false,
          cachedFrames: [],
          callbacks: [],
        },
      } as never
    );
    return {
      promise: Promise.resolve(volume),
      decache: () => volume.destroy(),
      cancel: () => volume.cancelLoading(),
    };
  }) as never);
}

export interface DynamicVolumeOptions {
  dims: Dims;
  groups: number;
  volumeId?: string;
}

let dynSeq = 0;

export async function makeDynamicVolume(opts: DynamicVolumeOptions): Promise<IImageVolume> {
  registerSynthLoaders();
  const { dims, groups } = opts;
  const volumeId = opts.volumeId ?? `${SYNTH_DYNAMIC_SCHEME}:dyn${dynSeq++}`;
  const imageIdGroups = Array.from({ length: groups }, (_, g) =>
    Array.from({ length: dims.z }, (_, z) => synthImageId(dims, g, z))
  );
  const volume = await volumeLoader.createAndCacheVolume(volumeId, {
    imageIdGroups,
    dims,
  } as never);
  (globalThis as unknown as Record<string, unknown>).__dynVolume = volume;
  return volume;
}

/**
 * Resolve once every slice of the volume has been through the loader.
 *
 * Polls rather than trusting an event: cornerstone triggers IMAGE_VOLUME_MODIFIED
 * *before* it sets loadStatus.loaded, so the last event a listener sees still
 * reports the volume as unloaded and no further event ever arrives.
 */
export function whenFullyLoaded(volume: IImageVolume, timeoutMs = 60_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + timeoutMs;
    const tick = () => {
      if (volume.loadStatus?.loaded) {
        resolve();
        return;
      }
      if (performance.now() > deadline) {
        reject(new Error('timed out waiting for volume load'));
        return;
      }
      setTimeout(tick, 50);
    };
    tick();
  });
}
