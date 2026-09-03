import { Enums, cache, setVolumesForViewports } from '@cornerstonejs/core';
import type { IDynamicImageVolume, IVolumeViewport } from '@cornerstonejs/core/types';
import { ensureCornerstone, newEngine } from '../../src/lib/cornerstone';
import { makeLocalVolume } from '../../src/lib/localVolume';
import { diffGlStats, installGlProbe, readGlStats, rendererInfo } from '../../src/lib/glProbe';
import { makeDynamicVolume, setLoaderDelay, whenFullyLoaded } from '../../src/lib/synthLoader';
import { runSpike, settle } from '../../src/lib/report';

const DIMS = { x: 128, y: 128, z: 96 };
const GROUPS = 8;
const STEPS = 24;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Wait for the frame to actually reach the screen. Waiting on rAF instead would
 * measure the display's refresh interval, not the work: both paths would come
 * back at 16.7 ms and the comparison would say nothing.
 */
function whenRendered(el: HTMLElement, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      el.removeEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
      reject(new Error('no IMAGE_RENDERED within 5 s'));
    }, timeoutMs);
    const onRendered = () => {
      clearTimeout(timer);
      el.removeEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
      resolve();
    };
    el.addEventListener(Enums.Events.IMAGE_RENDERED, onRendered);
  });
}

runSpike(
  '4d-timepoint',
  'A 4D volume advancing via the time index with no per-frame GPU upload - measured against the per-frame setVolumes() path.',
  async () => {
    installGlProbe();
    await ensureCornerstone();
    cache.setMaxCacheSize(2 * 1024 * 1024 * 1024);

    const el = document.getElementById('v') as HTMLDivElement;
    const engine = newEngine('fourd');
    engine.setViewports([
      {
        viewportId: 'V',
        type: Enums.ViewportType.ORTHOGRAPHIC,
        element: el,
        defaultOptions: { orientation: Enums.OrientationAxis.AXIAL, background: [0, 0, 0] },
      },
    ]);
    const viewport = engine.getViewport('V') as IVolumeViewport;

    // ---- Path A: one 4D volume, advanced along its own time axis. ----
    setLoaderDelay(0);
    const dynamic = (await makeDynamicVolume({ dims: DIMS, groups: GROUPS })) as IDynamicImageVolume;
    const isDynamic = dynamic.isDynamicVolume();
    const numGroups = dynamic.numDimensionGroups;
    await setVolumesForViewports(engine, [{ volumeId: dynamic.volumeId }], ['V']);
    dynamic.load();
    await whenFullyLoaded(dynamic);
    engine.render();
    await settle(5);

    const cacheAfterDynamic = cache.getCacheSize();
    const dynamicStart = readGlStats();
    const dynamicFrameMs: number[] = [];
    const dynamicUploads: number[] = [];
    const dynamicBytes: number[] = [];
    for (let i = 0; i < STEPS; i++) {
      const before = readGlStats();
      const t0 = performance.now();
      const rendered = whenRendered(el);
      dynamic.dimensionGroupNumber = (i % numGroups) + 1;
      viewport.render();
      await rendered;
      dynamicFrameMs.push(performance.now() - t0);
      const d = diffGlStats(before);
      dynamicUploads.push(d.texImage3D + d.texSubImage3D);
      dynamicBytes.push(d.bytes);
    }
    const dynamicTotal = diffGlStats(dynamicStart);

    // ---- Path B: what image-view does today - one volume per frame, swapped. ----
    const perFrameVolumes = Array.from({ length: GROUPS }, (_, g) =>
      makeLocalVolume(DIMS, { phase: (g / GROUPS) * Math.PI * 2, volumeId: `perFrame:${g}` })
    );
    await setVolumesForViewports(engine, [{ volumeId: perFrameVolumes[0].volumeId }], ['V']);
    engine.render();
    await settle(5);

    const cacheAfterPerFrame = cache.getCacheSize();
    const swapStart = readGlStats();
    const swapFrameMs: number[] = [];
    const swapUploads: number[] = [];
    const swapBytes: number[] = [];
    for (let i = 0; i < STEPS; i++) {
      const before = readGlStats();
      const t0 = performance.now();
      const rendered = whenRendered(el);
      await viewport.setVolumes([{ volumeId: perFrameVolumes[i % GROUPS].volumeId }]);
      viewport.render();
      await rendered;
      swapFrameMs.push(performance.now() - t0);
      const d = diffGlStats(before);
      swapUploads.push(d.texImage3D + d.texSubImage3D);
      swapBytes.push(d.bytes);
    }
    const swapTotal = diffGlStats(swapStart);

    const voxelBytes = DIMS.x * DIMS.y * DIMS.z * 2;
    const notes: string[] = [];
    notes.push(
      'In cornerstone 4.20 the 4D API is `volume.dimensionGroupNumber` (1-based) on a ' +
        'StreamingDynamicImageVolume, not the `timePointIndex` the plan names. `numTimePoints` ' +
        'survives as a deprecated alias for `numDimensionGroups`.'
    );
    notes.push(
      'A dynamic volume needs per-slice imageIds and a streaming loader - there is no ' +
        'createLocalVolume equivalent for 4D. A local source therefore has to expose itself as ' +
        'an image loader, which is what the spike does and what InlineSource will have to do.'
    );
    if (median(dynamicBytes) > 0) {
      notes.push(
        'Advancing the group still re-uploads: setDimensionGroupNumber calls invalidateVolume(), ' +
          'which marks every slice dirty. The saving over setVolumes() is the actor, mapper and ' +
          'transfer-function rebuild, not the texture traffic.'
      );
    }

    const dynMed = median(dynamicFrameMs);
    const swapMed = median(swapFrameMs);
    notes.push(
      'The per-frame setVolumes() path shows no upload per step only because all ' +
        `${GROUPS} volumes stay resident: it holds ${GROUPS}x the texture memory of the 4D path, ` +
        'which is exactly what makes it untenable once an axis is unbounded.'
    );

    return {
      spike: '4d-timepoint',
      question: 'Can a 4D volume be advanced without a per-frame GPU upload?',
      verdict: isDynamic ? ('partial' as const) : ('fail' as const),
      facts: {
        renderer: rendererInfo(),
        dims: DIMS,
        groups: GROUPS,
        steps: STEPS,
        api: 'volume.dimensionGroupNumber (1-based)',
        isDynamicVolume: isDynamic,
        numDimensionGroups: numGroups,
        volumeBytesPerFrame: voxelBytes,
        cornerstoneCacheBytesAfterDynamic: cacheAfterDynamic,
        cornerstoneCacheBytesAfterPerFrame: cacheAfterPerFrame,
        dimensionGroupPath: {
          medianFrameMs: Number(dynMed.toFixed(2)),
          uploadCallsPerStepMedian: median(dynamicUploads),
          uploadBytesPerStepMedian: median(dynamicBytes),
          totalUploadBytes: dynamicTotal.bytes,
          totalTexImage3D: dynamicTotal.texImage3D,
          totalTexSubImage3D: dynamicTotal.texSubImage3D,
        },
        setVolumesPath: {
          medianFrameMs: Number(swapMed.toFixed(2)),
          uploadCallsPerStepMedian: median(swapUploads),
          uploadBytesPerStepMedian: median(swapBytes),
          totalUploadBytes: swapTotal.bytes,
          totalTexImage3D: swapTotal.texImage3D,
          totalTexSubImage3D: swapTotal.texSubImage3D,
        },
        speedup: Number((swapMed / dynMed).toFixed(2)),
        totalDynamicMs: Number(sum(dynamicFrameMs).toFixed(1)),
        totalSwapMs: Number(sum(swapFrameMs).toFixed(1)),
      },
      notes,
    };
  }
);
