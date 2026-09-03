import {
  Enums,
  cache,
  imageLoader,
  imageLoadPoolManager,
  setVolumesForViewports,
} from '@cornerstonejs/core';
import type { IDynamicImageVolume, IVolumeViewport } from '@cornerstonejs/core/types';
import { ensureCornerstone, newEngine } from '../../src/lib/cornerstone';
import {
  clearRequestLog,
  makeDynamicVolume,
  registerSynthLoaders,
  requestLog,
  setLoaderDelay,
  synthImageId,
} from '../../src/lib/synthLoader';
import { runSpike, settle } from '../../src/lib/report';

const DIMS = { x: 32, y: 32, z: 32 };
const GROUPS = 4;
const SLAB = [12, 20] as const; // the slices actually on screen
const DELAY_MS = 12;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Enqueue through the pool, which is the only place priority is honoured. */
function enqueue(imageId: string, priority: number, requestType: Enums.RequestType): void {
  imageLoadPoolManager.addRequest(
    () =>
      imageLoader
        .loadAndCacheImage(imageId, { priority, requestType })
        .catch(() => undefined) as unknown as Promise<void>,
    requestType,
    { imageId },
    priority
  );
}

const loadedOrder = () => requestLog.filter((r) => r.outcome !== 'aborted').map((r) => r.imageId);

runSpike(
  'lazy-priority',
  'Can cornerstone’s streaming loader and imageLoadPoolManager be steered to load the displayed slab first, with in-flight prefetches cancellable?',
  async () => {
    await ensureCornerstone();
    registerSynthLoaders();
    cache.setMaxCacheSize(1024 * 1024 * 1024);
    setLoaderDelay(DELAY_MS);
    imageLoadPoolManager.setMaxSimultaneousRequests(Enums.RequestType.Prefetch, 2);
    imageLoadPoolManager.setMaxSimultaneousRequests(Enums.RequestType.Interaction, 2);

    const notes: string[] = [];

    // ---- Part 1: does the pool honour our tiering? ----
    const tier1: string[] = [];
    const tier2: string[] = [];
    const tier3: string[] = [];
    for (let g = 0; g < GROUPS; g++) {
      for (let z = 0; z < DIMS.z; z++) {
        const id = synthImageId(DIMS, g, z);
        if (g === 0 && z >= SLAB[0] && z <= SLAB[1]) tier1.push(id);
        else if (g === 0 || g === 1) tier2.push(id);
        else tier3.push(id);
      }
    }
    const tier1Set = new Set(tier1);
    const tier2Set = new Set(tier2);

    /**
     * Enqueue worst-tier-first, so an order that comes out right can only be the
     * pool's doing and not our insertion order.
     *
     * `singleType` is the variable under test: the pool keeps one queue per
     * RequestType and round-robins between them, so priority only totally orders
     * requests that share a type.
     */
    async function runTiering(singleType: boolean) {
      clearRequestLog();
      cache.purgeCache();
      const tierType = singleType ? Enums.RequestType.Prefetch : Enums.RequestType.Interaction;
      for (const id of tier3) enqueue(id, 30, Enums.RequestType.Prefetch);
      for (const id of tier2) enqueue(id, 20, Enums.RequestType.Prefetch);
      for (const id of tier1) enqueue(id, 0, tierType);

      const total = tier1.length + tier2.length + tier3.length;
      const deadline = performance.now() + 60_000;
      while (requestLog.length < total && performance.now() < deadline) await sleep(20);

      const order = loadedOrder();
      // The pool starts draining on the first addRequest, so whatever was enqueued
      // first is already in flight before the higher tiers exist. That head start is
      // a property of the pool, not a failure of prioritization - count it, don't
      // let it decide the verdict.
      const headStart = order.findIndex((id) => tier1Set.has(id));
      const lastTier1 = order.reduce((acc, id, i) => (tier1Set.has(id) ? i : acc), -1);
      const firstTier2 = order.findIndex((id) => tier2Set.has(id));
      const firstTier3 = order.findIndex((id) => !tier1Set.has(id) && !tier2Set.has(id));
      return {
        requestTypes: singleType ? 'all tiers on RequestType.Prefetch' : 'tier 1 on Interaction, tiers 2-3 on Prefetch',
        displayedSlabFirst: firstTier2 === -1 || lastTier1 < firstTier2,
        tailAfterSlab: firstTier3 === -1 || firstTier3 > lastTier1,
        lastTier1Index: lastTier1,
        firstTier2Index: firstTier2,
        firstTier3Index: firstTier3,
        firstTwelveLoaded: order.slice(0, 12),
        releasedBeforeSlabStarted: headStart,
      };
    }

    const mixedTypes = await runTiering(false);
    const oneType = await runTiering(true);
    const slabFirst = oneType.displayedSlabFirst;
    const tailLast = oneType.tailAfterSlab || oneType.firstTier3Index < oneType.releasedBeforeSlabStarted;
    if (!mixedTypes.displayedSlabFirst) {
      notes.push(
        'Spreading tiers across RequestTypes breaks the ordering: the pool drains one queue ' +
          'per type concurrently, so a tier-3 Prefetch runs alongside a tier-1 Interaction. ' +
          'Priority totally orders requests only within one type.'
      );
    }
    if (!slabFirst) {
      notes.push(
        `Even on a single request type the displayed slab did not finish first ` +
          `(last tier-1 at ${oneType.lastTier1Index}, first tier-2 at ${oneType.firstTier2Index}).`
      );
    }

    // ---- Part 2: is a queued prefetch cancellable? ----
    clearRequestLog();
    cache.purgeCache();
    const keep = tier1.slice();
    const abandon = tier3.slice();
    for (const id of abandon) enqueue(id, 30, Enums.RequestType.Prefetch);
    for (const id of keep) enqueue(id, 0, Enums.RequestType.Interaction);
    // The user scrubbed away: drop everything queued for the abandoned position.
    const abandonSet = new Set(abandon);
    imageLoadPoolManager.filterRequests(
      (req) => !abandonSet.has(req.additionalDetails.imageId ?? '')
    );
    const deadline2 = performance.now() + 60_000;
    while (
      requestLog.filter((r) => keep.includes(r.imageId)).length < keep.length &&
      performance.now() < deadline2
    ) {
      await sleep(20);
    }
    await sleep(DELAY_MS * 4);
    const abandonedStarted = requestLog.filter((r) => abandonSet.has(r.imageId)).length;
    const keptStarted = requestLog.filter((r) => keep.includes(r.imageId)).length;
    const cancellable = abandonedStarted < abandon.length && keptStarted === keep.length;
    if (!cancellable) {
      notes.push(
        `filterRequests dropped ${abandon.length - abandonedStarted} of ${abandon.length} queued prefetches.`
      );
    }
    notes.push(
      `The pool begins draining on the first addRequest: ${oneType.releasedBeforeSlabStarted} ` +
        'request(s) were already released before the tier-1 batch existed. A Prefetcher must ' +
        'enqueue the displayed slab first rather than relying on priority to overtake.'
    );
    notes.push(
      'A cancelled load surfaces as an unhandled promise rejection unless the source resolves ' +
        'instead of rejecting: cornerstone holds the load promise in its cache without a catch. ' +
        'InlineSource/HttpSource should settle aborted requests, not reject them.'
    );
    notes.push(
      'filterRequests only drops requests still queued: one already released to the loader runs to ' +
        'completion. Anything genuinely in flight needs an AbortSignal inside the source itself, ' +
        'which is why VolumeSource.getSlab takes one.'
    );

    // ---- Part 3: does swapping the displayed position reuse the loader? ----
    clearRequestLog();
    cache.purgeCache();
    const el = document.getElementById('v') as HTMLDivElement;
    const engine = newEngine('lazy');
    engine.setViewports([
      {
        viewportId: 'V',
        type: Enums.ViewportType.ORTHOGRAPHIC,
        element: el,
        defaultOptions: { orientation: Enums.OrientationAxis.AXIAL, background: [0, 0, 0] },
      },
    ]);
    const volume = (await makeDynamicVolume({ dims: DIMS, groups: GROUPS })) as IDynamicImageVolume;
    await setVolumesForViewports(engine, [{ volumeId: volume.volumeId }], ['V']);

    volume.load();
    const nativeDeadline = performance.now() + 60_000;
    while (requestLog.length < GROUPS * DIMS.z && performance.now() < nativeDeadline) {
      await sleep(20);
    }
    // Cornerstone's own order for a dynamic volume: current group, then outward.
    const nativeGroupOrder = [...new Set(requestLog.map((r) => r.group))];
    const nativeStartsWithDisplayed = nativeGroupOrder[0] === 0;

    const beforeSwap = requestLog.length;
    const viewport = engine.getViewport('V') as IVolumeViewport;
    volume.dimensionGroupNumber = 3;
    viewport.render();
    await settle(5);
    await sleep(DELAY_MS * 4);
    const refetchedOnSwap = requestLog.length - beforeSwap;
    const sameVolumeObject = engine.getViewport('V').getActors().length === 1;

    return {
      spike: 'lazy-priority',
      question: 'Can the cornerstone request pool be steered, and does an axis swap reuse the loader?',
      verdict: slabFirst && tailLast && cancellable ? ('pass' as const) : ('partial' as const),
      facts: {
        dims: DIMS,
        groups: GROUPS,
        perRequestDelayMs: DELAY_MS,
        tierSizes: { tier1: tier1.length, tier2: tier2.length, tier3: tier3.length },
        prioritySteering: { mixedRequestTypes: mixedTypes, singleRequestType: oneType },
        cancellation: {
          cancellable,
          abandonedQueued: abandon.length,
          abandonedActuallyStarted: abandonedStarted,
          keptCompleted: keptStarted,
        },
        axisSwap: {
          nativeVolumeLoadGroupOrder: nativeGroupOrder,
          nativeStartsWithDisplayedGroup: nativeStartsWithDisplayed,
          requestsCausedBySwap: refetchedOnSwap,
          actorsAfterSwap: sameVolumeObject,
        },
      },
      notes,
    };
  }
);
