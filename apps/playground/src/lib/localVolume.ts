import { volumeLoader } from '@cornerstonejs/core';
import type { IImageVolume, Mat3, Metadata, Point3 } from '@cornerstonejs/core/types';
import { type Dims, IDENTITY_DIRECTION, point3, scalarVolume } from './synthetic';

export function volumeMetadata(dims: Dims, spacing: Point3): Metadata {
  return {
    BitsAllocated: 16,
    BitsStored: 16,
    SamplesPerPixel: 1,
    HighBit: 15,
    PhotometricInterpretation: 'MONOCHROME2',
    PixelRepresentation: 0,
    Modality: 'CT',
    ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
    PixelSpacing: [spacing[1], spacing[0]],
    FrameOfReferenceUID: 'SPIKE_FOR',
    Columns: dims.x,
    Rows: dims.y,
    voiLut: [{ windowWidth: 1600, windowCenter: 700 }],
    VOILUTFunction: 'LINEAR',
  };
}

let seq = 0;

/** A cached, fully resident 3D volume — no loader, no network, no streaming. */
export function makeLocalVolume(
  dims: Dims,
  opts: { spacing?: Point3; phase?: number; volumeId?: string } = {}
): IImageVolume {
  const spacing = opts.spacing ?? ([1, 1, 1] as Point3);
  const volumeId = opts.volumeId ?? `spikeVolume:${seq++}`;
  return volumeLoader.createLocalVolume(volumeId, {
    metadata: volumeMetadata(dims, spacing),
    dimensions: point3(dims),
    spacing,
    origin: [0, 0, 0],
    direction: [...IDENTITY_DIRECTION] as unknown as Mat3,
    scalarData: scalarVolume(dims, opts.phase ?? 0),
  });
}
