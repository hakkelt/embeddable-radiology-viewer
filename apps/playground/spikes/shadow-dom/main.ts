import { Enums, setVolumesForViewports } from '@cornerstonejs/core';
import type { IVolumeViewport } from '@cornerstonejs/core/types';
import * as tools from '@cornerstonejs/tools';
import { ensureCornerstone, newEngine } from '../../src/lib/cornerstone';
import { makeLocalVolume } from '../../src/lib/localVolume';
import { rendererInfo } from '../../src/lib/glProbe';
import { runSpike, settle } from '../../src/lib/report';

const { ToolGroupManager, WindowLevelTool, LengthTool, TrackballRotateTool } = tools;
const MouseBindings = tools.Enums.MouseBindings;

const DIMS = { x: 64, y: 64, z: 48 };

function pointerAt(type: string, el: Element, dx: number, dy: number): PointerEvent {
  const r = el.getBoundingClientRect();
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: r.left + dx,
    clientY: r.top + dy,
    buttons: type === 'pointerup' ? 0 : 1,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
  });
}

// Cornerstone binds mouse* as well as pointer* events.
function mouseAt(type: string, el: Element, dx: number, dy: number): MouseEvent {
  const r = el.getBoundingClientRect();
  return new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: r.left + dx,
    clientY: r.top + dy,
    buttons: type === 'mouseup' ? 0 : 1,
    button: 0,
  });
}

async function drag(el: Element, from: [number, number], to: [number, number]) {
  el.dispatchEvent(pointerAt('pointerdown', el, from[0], from[1]));
  el.dispatchEvent(mouseAt('mousedown', el, from[0], from[1]));
  await settle(1);
  const steps = 8;
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    document.dispatchEvent(pointerAt('pointermove', el, x, y));
    document.dispatchEvent(mouseAt('mousemove', el, x, y));
    await settle(1);
  }
  document.dispatchEvent(pointerAt('pointerup', el, to[0], to[1]));
  document.dispatchEvent(mouseAt('mouseup', el, to[0], to[1]));
  await settle(2);
}

function canvasIsBlank(canvas: HTMLCanvasElement): boolean {
  const probe = document.createElement('canvas');
  probe.width = canvas.width;
  probe.height = canvas.height;
  const ctx = probe.getContext('2d');
  if (!ctx) return true;
  ctx.drawImage(canvas, 0, 0);
  const { data } = ctx.getImageData(0, 0, probe.width, probe.height);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) return false;
  }
  return true;
}

runSpike(
  'shadow-dom',
  'Does cornerstone work inside an open shadow root - pointer events, getBoundingClientRect, tool hit-testing, TrackballRotate drag?',
  async () => {
    await ensureCornerstone();

    // Everything below lives inside an open shadow root; nothing is in the light DOM.
    const host = document.getElementById('host') as HTMLDivElement;
    const root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent =
      ':host{display:block;width:100%;height:100%} .cell{width:50%;height:100%;float:left;position:relative}';
    root.appendChild(style);

    const axialEl = document.createElement('div');
    const volEl = document.createElement('div');
    axialEl.className = 'cell';
    volEl.className = 'cell';
    root.append(axialEl, volEl);

    const engine = newEngine('shadow');
    engine.setViewports([
      {
        viewportId: 'AXIAL',
        type: Enums.ViewportType.ORTHOGRAPHIC,
        element: axialEl,
        defaultOptions: { orientation: Enums.OrientationAxis.AXIAL, background: [0, 0, 0] },
      },
      {
        viewportId: 'VOL3D',
        type: Enums.ViewportType.VOLUME_3D,
        element: volEl,
        defaultOptions: { orientation: Enums.OrientationAxis.CORONAL, background: [0, 0, 0] },
      },
    ]);

    const volume = makeLocalVolume(DIMS);
    await setVolumesForViewports(engine, [{ volumeId: volume.volumeId }], ['AXIAL', 'VOL3D']);
    engine.renderViewports(['AXIAL', 'VOL3D']);
    await settle(5);

    const notes: string[] = [];

    // 1. Does the canvas land inside the shadow root, and does its rect match the host box?
    const axialCanvas = axialEl.querySelector('canvas') as HTMLCanvasElement | null;
    const hostRect = host.getBoundingClientRect();
    const elRect = axialEl.getBoundingClientRect();
    const rectSane =
      !!axialCanvas &&
      Math.abs(elRect.left - hostRect.left) < 1 &&
      Math.abs(elRect.width - hostRect.width / 2) < 2 &&
      elRect.width > 0;
    if (!rectSane) {
      notes.push('getBoundingClientRect inside the shadow root did not match the host box');
    }

    // 2. Does anything actually paint? Reading a WebGL canvas back through a 2D
    // context is unreliable without preserveDrawingBuffer, so this is only a hint;
    // the runner's element screenshot is the authoritative check.
    const painted = !!axialCanvas && !canvasIsBlank(axialCanvas);

    // 3. Tools.
    const groupId = 'shadowGroup';
    ToolGroupManager.destroyToolGroup(groupId);
    const group = ToolGroupManager.createToolGroup(groupId);
    if (!group) throw new Error('tool group could not be created');
    group.addTool(WindowLevelTool.toolName);
    group.addTool(LengthTool.toolName);
    group.addViewport('AXIAL', engine.id);
    group.setToolActive(WindowLevelTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });

    const axial = engine.getViewport('AXIAL') as IVolumeViewport;
    const before = axial.getProperties()?.voiRange;
    await drag(axialEl, [30, 30], [90, 70]);
    const afterVoi = axial.getProperties()?.voiRange;
    const voiChanged =
      !!before && !!afterVoi && (before.lower !== afterVoi.lower || before.upper !== afterVoi.upper);
    if (!voiChanged) {
      notes.push('WindowLevelTool did not react to events dispatched at the shadow element');
    }

    // 4. Annotation hit-testing: draw a length annotation and read it back.
    group.setToolActive(LengthTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
    group.setToolPassive(WindowLevelTool.toolName);
    await drag(axialEl, [40, 40], [100, 100]);
    const annotations = tools.annotation.state.getAnnotations(LengthTool.toolName, axialEl) ?? [];
    const annotated = annotations.length > 0;
    if (!annotated) notes.push('LengthTool created no annotation from a shadow-root drag');

    // 5. TrackballRotate on the 3D viewport.
    const group3dId = 'shadowGroup3d';
    ToolGroupManager.destroyToolGroup(group3dId);
    const group3d = ToolGroupManager.createToolGroup(group3dId);
    if (!group3d) throw new Error('3D tool group could not be created');
    group3d.addTool(TrackballRotateTool.toolName);
    group3d.addViewport('VOL3D', engine.id);
    group3d.setToolActive(TrackballRotateTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
    const vol3d = engine.getViewport('VOL3D') as IVolumeViewport;
    const camBefore = vol3d.getCamera();
    await drag(volEl, [60, 60], [140, 110]);
    const camAfter = vol3d.getCamera();
    const rotated =
      JSON.stringify(camBefore.position ?? null) !== JSON.stringify(camAfter.position ?? null) ||
      JSON.stringify(camBefore.viewUp ?? null) !== JSON.stringify(camAfter.viewUp ?? null);
    if (!rotated) notes.push('TrackballRotate left the 3D camera untouched');

    // Left for the runner to exercise with a real (trusted, retargeted) mouse.
    Object.assign(window, {
      __shadow: {
        voi: () => axial.getProperties()?.voiRange,
        camera: () => vol3d.getCamera(),
        rect: () => axialEl.getBoundingClientRect().toJSON(),
        activateWindowLevel: () => {
          group.setToolPassive(LengthTool.toolName);
          group.setToolActive(WindowLevelTool.toolName, {
            bindings: [{ mouseButton: MouseBindings.Primary }],
          });
        },
      },
    });

    const ok = rectSane && voiChanged && annotated && rotated;
    return {
      spike: 'shadow-dom',
      question: 'Does cornerstone work inside an open shadow root?',
      verdict: ok ? ('pass' as const) : ('partial' as const),
      facts: {
        renderer: rendererInfo(),
        canvasInShadowRoot: !!axialCanvas,
        rectMatchesHost: rectSane,
        canvasReadbackNonBlank: painted,
        windowLevelResponds: voiChanged,
        annotationCreated: annotated,
        trackballRotates: rotated,
        annotationCount: annotations.length,
      },
      notes,
    };
  }
);
