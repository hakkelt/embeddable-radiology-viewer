import { Enums, setVolumesForViewports } from '@cornerstonejs/core';
import type { IVolumeViewport } from '@cornerstonejs/core/types';
import { ensureCornerstone, newEngine } from '../../src/lib/cornerstone';
import { makeLocalVolume } from '../../src/lib/localVolume';
import { installGlProbe, rendererInfo, resetGlStats, readGlStats } from '../../src/lib/glProbe';
import { nextFrame, runSpike, settle } from '../../src/lib/report';

const DIMS = { x: 128, y: 128, z: 96 };
const FRAMES = 60;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

runSpike(
  'dual-3d',
  'Two VOLUME_3D viewports side by side, CSS-clipped, orbit synchronized. Frame rate?',
  async () => {
    installGlProbe();
    await ensureCornerstone();

    const aEl = document.getElementById('a') as HTMLDivElement;
    const bEl = document.getElementById('b') as HTMLDivElement;

    // The comparison geometry the spec calls for: both viewports fill the whole
    // cell, and the divider is a clip on the one in front. No re-layout on drag.
    const split = 50;
    aEl.style.clipPath = `inset(0 ${100 - split}% 0 0)`;
    bEl.style.clipPath = `inset(0 0 0 ${split}%)`;

    const engine = newEngine('dual3d');
    engine.setViewports([
      {
        viewportId: 'A',
        type: Enums.ViewportType.VOLUME_3D,
        element: aEl,
        defaultOptions: { orientation: Enums.OrientationAxis.CORONAL, background: [0, 0, 0] },
      },
      {
        viewportId: 'B',
        type: Enums.ViewportType.VOLUME_3D,
        element: bEl,
        defaultOptions: { orientation: Enums.OrientationAxis.CORONAL, background: [0, 0, 0] },
      },
    ]);

    const volA = makeLocalVolume(DIMS, { phase: 0 });
    const volB = makeLocalVolume(DIMS, { phase: Math.PI / 2 });
    await setVolumesForViewports(engine, [{ volumeId: volA.volumeId }], ['A']);
    await setVolumesForViewports(engine, [{ volumeId: volB.volumeId }], ['B']);
    engine.renderViewports(['A', 'B']);
    await settle(10);

    const a = engine.getViewport('A') as IVolumeViewport;
    const b = engine.getViewport('B') as IVolumeViewport;

    // Camera link: B mirrors A. This is the phase-2 LinkManager 'linked' policy,
    // stripped to its minimum, to see what it costs at 3D frame rates.
    let syncCount = 0;
    const onCameraModified = () => {
      syncCount++;
      b.setCamera(a.getCamera());
      b.render();
    };
    aEl.addEventListener(Enums.Events.CAMERA_MODIFIED, onCameraModified);

    // Warm up: first frames include shader compilation and the initial upload.
    for (let i = 0; i < 5; i++) {
      a.setCamera({ ...a.getCamera() });
      engine.renderViewports(['A', 'B']);
      await nextFrame();
    }

    const statsBefore = readGlStats();
    resetGlStats();

    const camera = a.getCamera();
    const focal = camera.focalPoint as [number, number, number];
    const eye = camera.position as [number, number, number];
    const radius = Math.hypot(
      eye[0] - focal[0],
      eye[1] - focal[1],
      eye[2] - focal[2]
    );
    const frameTimes: number[] = [];
    for (let i = 0; i < FRAMES; i++) {
      const t = (i / FRAMES) * Math.PI * 2;
      const start = performance.now();
      a.setCamera({
        ...camera,
        position: [
          focal[0] + radius * Math.sin(t),
          focal[1] + radius * Math.cos(t) * 0.2,
          focal[2] + radius * Math.cos(t),
        ],
      });
      a.render();
      await nextFrame();
      frameTimes.push(performance.now() - start);
    }

    const orbitStats = readGlStats();
    aEl.removeEventListener(Enums.Events.CAMERA_MODIFIED, onCameraModified);

    const med = median(frameTimes);
    const fps = 1000 / med;
    const info = rendererInfo();
    const notes: string[] = [];
    if (info.software) {
      notes.push(
        'Rendered on a software rasterizer, so the frame rate is a floor, not a laptop-GPU figure. ' +
          'The structural findings (clip works, camera link costs no re-upload) are hardware independent.'
      );
    }
    if (orbitStats.texImage3D > 0) {
      notes.push('Orbiting re-uploaded a 3D texture, which it should not.');
    }
    if (syncCount < FRAMES) {
      notes.push(`CAMERA_MODIFIED fired ${syncCount} times for ${FRAMES} camera writes.`);
    }

    const cameraLinked =
      JSON.stringify(a.getCamera().position) === JSON.stringify(b.getCamera().position);
    if (!cameraLinked) notes.push('B did not follow A.');

    return {
      spike: 'dual-3d',
      question: 'Two clipped VOLUME_3D viewports with a synchronized orbit - does it work, and how fast?',
      verdict: cameraLinked && orbitStats.texImage3D === 0 ? ('pass' as const) : ('partial' as const),
      facts: {
        renderer: info,
        dims: DIMS,
        frames: FRAMES,
        medianFrameMs: Number(med.toFixed(2)),
        p90FrameMs: Number(
          [...frameTimes].sort((x, y) => x - y)[Math.floor(FRAMES * 0.9)].toFixed(2)
        ),
        fps: Number(fps.toFixed(1)),
        cameraLinked,
        cameraSyncEvents: syncCount,
        uploadsDuringSetup: statsBefore,
        uploadsDuringOrbit: orbitStats,
      },
      notes,
    };
  }
);
