import { Enums, setVolumesForViewports } from '@cornerstonejs/core';
import { ensureCornerstone, newEngine } from './cornerstone';
import { makeLocalVolume } from './localVolume';
import { rendererInfo } from './glProbe';

export interface EnvProbe {
  href: string;
  importMetaUrl: string;
  importMetaScheme: string;
  relativeUrlResolves: string | null;
  moduleWorkerFromUrl: string | 'ok';
  workerFromBlob: string | 'ok';
  wasmCompiles: string | 'ok';
  webgl2: ReturnType<typeof rendererInfo>;
  offscreenCanvas: boolean;
  crossOriginIsolated: boolean;
  sharedArrayBuffer: boolean;
  cornerstoneRenders: string | 'ok';
  canvasNonBlank: boolean;
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

// The smallest valid wasm module: `(module)`.
const EMPTY_WASM = new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

async function tryModuleWorkerFromUrl(): Promise<string> {
  try {
    // This is the pattern a bundler rewrites, and the one that breaks when the
    // module itself was loaded from a blob: URL - which is how anywidget serves ESM.
    const url = new URL('./probe.worker.ts', import.meta.url);
    const worker = new Worker(url, { type: 'module' });
    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('worker did not reply in 5 s')), 5000);
      worker.onmessage = (e) => {
        clearTimeout(timer);
        resolve(String(e.data));
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(e.message || 'worker error'));
      };
      worker.postMessage('ping');
    });
    worker.terminate();
    return reply === 'pong' ? 'ok' : `unexpected reply: ${reply}`;
  } catch (err) {
    return message(err);
  }
}

async function tryBlobWorker(): Promise<string> {
  try {
    const blob = new Blob(['self.onmessage=()=>self.postMessage("pong")'], {
      type: 'text/javascript',
    });
    const worker = new Worker(URL.createObjectURL(blob));
    const reply = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('blob worker did not reply in 5 s')), 5000);
      worker.onmessage = (e) => {
        clearTimeout(timer);
        resolve(String(e.data));
      };
      worker.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error(e.message || 'worker error'));
      };
      worker.postMessage('ping');
    });
    worker.terminate();
    return reply === 'pong' ? 'ok' : `unexpected reply: ${reply}`;
  } catch (err) {
    return message(err);
  }
}

function canvasNonBlank(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas');
  probe.width = canvas.width;
  probe.height = canvas.height;
  const ctx = probe.getContext('2d');
  if (!ctx) return false;
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) return true;
  }
  return false;
}

/**
 * Everything the viewer needs from its host, probed one capability at a time so a
 * notebook that fails does so with a named cause rather than a blank output cell.
 */
export async function probeEnvironment(container: HTMLElement): Promise<EnvProbe> {
  const importMetaUrl = import.meta.url;
  let relativeUrlResolves: string | null = null;
  try {
    relativeUrlResolves = new URL('./sibling.js', importMetaUrl).href;
  } catch {
    relativeUrlResolves = null;
  }

  let wasmCompiles: string = 'ok';
  try {
    await WebAssembly.compile(EMPTY_WASM.buffer as ArrayBuffer);
  } catch (err) {
    wasmCompiles = message(err);
  }

  const [moduleWorkerFromUrl, workerFromBlob] = await Promise.all([
    tryModuleWorkerFromUrl(),
    tryBlobWorker(),
  ]);

  let cornerstoneRenders = 'ok';
  let nonBlank = false;
  try {
    const el = document.createElement('div');
    el.style.cssText = 'width:256px;height:256px;position:relative;background:#000';
    container.appendChild(el);
    await ensureCornerstone();
    const engine = newEngine('probe');
    engine.setViewports([
      {
        viewportId: 'PROBE',
        type: Enums.ViewportType.ORTHOGRAPHIC,
        element: el,
        defaultOptions: { orientation: Enums.OrientationAxis.AXIAL, background: [0, 0, 0] },
      },
    ]);
    const volume = makeLocalVolume({ x: 48, y: 48, z: 32 });
    const rendered = new Promise<void>((resolve) => {
      const done = () => {
        el.removeEventListener(Enums.Events.IMAGE_RENDERED, done);
        resolve();
      };
      el.addEventListener(Enums.Events.IMAGE_RENDERED, done);
      setTimeout(done, 5000);
    });
    await setVolumesForViewports(engine, [{ volumeId: volume.volumeId }], ['PROBE']);
    engine.render();
    await rendered;
    await new Promise((r) => setTimeout(r, 300));
    el.setAttribute('data-volview-canvas', '1');
    const canvas = el.querySelector('canvas');
    nonBlank = canvas ? canvasNonBlank(canvas as HTMLCanvasElement) : false;
  } catch (err) {
    cornerstoneRenders = message(err);
  }

  return {
    href: location.href,
    importMetaUrl,
    importMetaScheme: new URL(importMetaUrl, location.href).protocol,
    relativeUrlResolves,
    moduleWorkerFromUrl,
    workerFromBlob,
    wasmCompiles,
    webgl2: rendererInfo(),
    offscreenCanvas: typeof OffscreenCanvas !== 'undefined',
    crossOriginIsolated: Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated),
    sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    cornerstoneRenders,
    canvasNonBlank: nonBlank,
  };
}
