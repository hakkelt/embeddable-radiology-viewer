import { groupCount, groupIndexFromSelection } from '../model/group';
import { isComplexDtype, isValidSelection, type Dtype, type Representation, type Selection, type VolumeMeta } from '../model/types';
import type { GetSlabRequest, VolumeSource } from './VolumeSource';

export type RealTypedArray = Uint8Array | Int16Array | Uint16Array | Float32Array;

/** Raw typed array or base64 blob already in the page — the only kind phase 1 implements. */
export type InlineData =
  | { kind: 'typed'; data: RealTypedArray | Float32Array }
  | { kind: 'base64'; base64: string; encoding: InlineEncoding };

export type InlineEncoding =
  | 'raw-uint8'
  | 'raw-int16'
  | 'raw-uint16'
  | 'raw-float32'
  | 'raw-complex64'
  | 'gzip-uint8'
  | 'gzip-int16'
  | 'gzip-uint16'
  | 'gzip-float32'
  | 'gzip-complex64';

function decodeBase64ToBuffer(base64: string): ArrayBuffer {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

async function decompressGzip(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  void writer.write(new Uint8Array(buffer));
  void writer.close();
  const reader = ds.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
}

function typedArrayForRawEncoding(buffer: ArrayBuffer, encoding: string): RealTypedArray | Float32Array {
  switch (encoding) {
    case 'raw-uint8':
      return new Uint8Array(buffer);
    case 'raw-int16':
      return new Int16Array(buffer);
    case 'raw-uint16':
      return new Uint16Array(buffer);
    case 'raw-float32':
      return new Float32Array(buffer);
    case 'raw-complex64':
      return new Float32Array(buffer); // interleaved [re, im, ...]
    default:
      throw new Error(`Unsupported encoding: ${encoding}`);
  }
}

async function decodeInlineData(data: InlineData): Promise<RealTypedArray | Float32Array> {
  if (data.kind === 'typed') return data.data;
  let buffer = decodeBase64ToBuffer(data.base64);
  if (data.encoding.startsWith('gzip-')) buffer = await decompressGzip(buffer);
  const rawEncoding = data.encoding.replace('gzip-', 'raw-');
  return typedArrayForRawEncoding(buffer, rawEncoding);
}

function componentsForDtype(dtype: Dtype): 1 | 2 {
  return isComplexDtype(dtype) ? 2 : 1;
}

let sourceSeq = 0;

/**
 * Data already resident in the page — a typed array or a base64 blob,
 * decoded with the same DecompressionStream('gzip') path the earlier
 * prototype used (it works and is the reason static export is possible).
 *
 * The whole hypervolume is held in one flat buffer, laid out x fastest, y,
 * z, then extra dims in declared order (model/group.ts). getSlab reads a
 * view into that buffer — no copy for a whole-volume request, a subarray
 * view for a z range.
 *
 * Complex samples are always resident as interleaved Float32 [re, im, ...],
 * component count 2 — `dtype: 'complex128'` describes the source precision
 * for callers that care, but InlineSource itself only ever holds Float32;
 * narrow complex128 data to Float32 before constructing it.
 */
export class InlineSource implements VolumeSource {
  readonly kind = 'inline';
  readonly deliversComplex: boolean;
  readonly instanceId = `inline-${++sourceSeq}`;

  private readonly meta: VolumeMeta;
  private readonly components: 1 | 2;
  private buffer: RealTypedArray | Float32Array | null = null;
  private decodePromise: Promise<void> | null = null;
  private readonly rawData: InlineData;

  constructor(meta: VolumeMeta, data: InlineData) {
    this.meta = meta;
    this.components = componentsForDtype(meta.dtype);
    this.deliversComplex = isComplexDtype(meta.dtype);
    this.rawData = data;

    const [x, y, z] = meta.dims;
    const voxelsPerVolume = x * y * z;
    const expectedLength = voxelsPerVolume * groupCount(meta.extra) * this.components;
    if (data.kind === 'typed' && data.data.length !== expectedLength) {
      throw new Error(
        `InlineSource data length (${data.data.length}) does not match dims ${x}x${y}x${z} * ` +
          `${groupCount(meta.extra)} group(s) * ${this.components} component(s) = ${expectedLength}`
      );
    }
  }

  async getMeta(): Promise<VolumeMeta> {
    return this.meta;
  }

  private async ensureDecoded(): Promise<void> {
    if (this.buffer) return;
    if (!this.decodePromise) {
      this.decodePromise = decodeInlineData(this.rawData).then((buf) => {
        this.buffer = buf;
      });
    }
    await this.decodePromise;
  }

  /** Byte length of the fully-decoded resident buffer, for the caller's own budgeting. */
  async residentByteLength(): Promise<number> {
    await this.ensureDecoded();
    return this.buffer!.byteLength;
  }

  /** The 3D-volume-sized (voxel-count) view into the resident buffer for one group. */
  async getGroupSamples(group: number): Promise<RealTypedArray | Float32Array> {
    await this.ensureDecoded();
    const [x, y, z] = this.meta.dims;
    const voxelsPerVolume = x * y * z;
    const start = group * voxelsPerVolume * this.components;
    const end = start + voxelsPerVolume * this.components;
    return this.buffer!.subarray(start, end) as RealTypedArray | Float32Array;
  }

  /** One z slice (or the whole group when z is omitted) as a components-wide view. */
  async getSlab(req: GetSlabRequest): Promise<ArrayBufferView> {
    if (!isValidSelection(this.meta, req.sel) && this.meta.extra.length > 0) {
      throw new Error(`Unknown or out-of-range selection: ${JSON.stringify(req.sel)}`);
    }
    const group = groupIndexFromSelection(this.meta, req.sel);
    const groupSamples = await this.getGroupSamples(group);

    if (req.z === undefined) return groupSamples;

    const [x, y] = this.meta.dims;
    const voxelsPerSlice = x * y;
    const [zStart, zEnd] = Array.isArray(req.z) ? req.z : [req.z, req.z];
    const start = zStart * voxelsPerSlice * this.components;
    const end = (zEnd + 1) * voxelsPerSlice * this.components;
    return groupSamples.subarray(start, end);
  }

  groupCount(): number {
    return groupCount(this.meta.extra);
  }
}

export function inlineSourceFromTyped(meta: VolumeMeta, data: RealTypedArray | Float32Array): InlineSource {
  return new InlineSource(meta, { kind: 'typed', data });
}

/** Unused type-only re-export so callers can name a Representation without a second import. */
export type { Representation, Selection };
