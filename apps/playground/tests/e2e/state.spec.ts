import { expect, test } from "../support/test";
import { ViewerHandle } from "../support/viewer";

/**
 * Serializable view state. What round-trips is the *view*: layout,
 * selection, representation, VOI, divider, link policies and playback rate.
 * Camera pose and session annotations are deliberately excluded (a restored
 * link must not fight the recipient's window size), so they are not asserted
 * here — their absence is the contract.
 */
test.describe.configure({ mode: "serial" });

test("every serialized field round-trips through the live element", async ({
	page,
}) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		compare: "cplx-nd",
		layout: "mpr",
	});

	// Move everything the state carries.
	await viewer.toolbar.layoutSelect.selectOption("single");
	await viewer.toolbar.representationSelect.selectOption("phase");
	await viewer.toolbar.setAxis("echo", 4);
	// The divider is per-cell and has no toolbar control — drive it directly.
	await page.evaluate(() => {
		const block = (window as any).__kvader.viewers[0].block;
		for (const cell of block.getCells())
			block.setDividerPosition(cell.cellId, 35);
	});
	await viewer.toolbar.within("compare", () =>
		viewer.toolbar.lockButton("voi").click(),
	);

	await expect.poll(() => viewer.representation()).toBe("phase");
	await expect.poll(async () => (await viewer.selection()).echo).toBe(4);

	const saved = await viewer.state();
	const image = await viewer.stats("axial");

	// Reload into a clean page, then restore.
	const restored = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		compare: "cplx-nd",
		layout: "mpr",
	});
	await page.evaluate(
		(state) => (window as any).__kvader.viewers[0].applyState(state),
		saved,
	);

	await expect.poll(() => restored.state()).toEqual(saved);
	await expect
		.poll(async () => (await restored.stats("axial")).hash)
		.toBe(image.hash);
});

test("an unknown key is ignored rather than fatal", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "dyn" });
	const saved = await viewer.state();

	const applied = await page.evaluate(async (state) => {
		try {
			await (window as any).__kvader.viewers[0].applyState({
				...(state as Record<string, unknown>),
				somethingFromTheFuture: { nested: true },
			});
			return "ok";
		} catch (err) {
			return String(err);
		}
	}, saved);

	expect(applied).toBe("ok");
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("a state that names only some of the axes is applied in full", async ({
	page,
}) => {
	// What `view(select={"channel": 7}, split=35)` sends from a notebook.
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		compare: "cplx-nd",
		layout: "single",
	});
	await viewer.toolbar.setAxis("echo", 4);
	const state = (await viewer.state()) as any;
	await page.evaluate(
		(s) => (window as any).__kvader.viewers[0].applyState(s),
		{
			...state,
			selection: { channel: 7 },
			divider: 35,
			links: { ...state.links, voi: "free" },
		},
	);

	expect(await viewer.selection()).toMatchObject({ echo: 4, channel: 7 });
	const applied = (await viewer.state()) as any;
	expect(Object.values(applied.divider)).toEqual([35]);
	expect(applied.links.voi).toBe("free");
});

test("a state in the URL hash restores on load", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		layout: "single",
	});
	await viewer.toolbar.representationSelect.selectOption("real");
	await viewer.toolbar.setAxis("channel", 7);
	await expect.poll(async () => (await viewer.selection()).channel).toBe(7);

	const param = await page.evaluate(() => {
		const w = window as any;
		// The page's own codec, so the link is built the way it is read.
		return w.__kvaderState.encodeStateToParam(
			w.__kvader.viewers[0].getState(),
		) as string;
	});

	await page.goto(
		`/examples/fixture/index.html?volume=cplx-nd&layout=single#state=${param}`,
	);
	const deep = new ViewerHandle(page);
	await deep.ready();

	expect(await deep.representation()).toBe("real");
	expect((await deep.selection()).channel).toBe(7);
});

test("state carries no camera pose and no annotations", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, { volume: "ct" });
	await viewer.toolbar.selectTool("probe");
	const box = (await viewer.canvas("axial").boundingBox())!;
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);

	const state = await viewer.state();
	const json = JSON.stringify(state);
	expect(json).not.toContain("camera");
	expect(json).not.toContain("focalPoint");
	expect(json).not.toContain("annotation");
});

test("undo and redo across ten mutations", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		layout: "single",
	});
	const flush = () =>
		page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => r(null))),
		);
	const undo = () =>
		page.evaluate(() => (window as any).__kvader.viewers[0].undo());
	const redo = () =>
		page.evaluate(() => (window as any).__kvader.viewers[0].redo());

	await flush();
	const states = [await viewer.state()];
	for (let i = 1; i <= 10; i++) {
		await viewer.toolbar.setAxis("channel", i);
		await expect.poll(async () => (await viewer.selection()).channel).toBe(i);
		await flush();
		states.push(await viewer.state());
	}

	for (let i = 9; i >= 0; i--) {
		await undo();
		await expect.poll(() => viewer.state()).toEqual(states[i]);
	}
	// Past the start is a no-op.
	await undo();
	expect(await viewer.state()).toEqual(states[0]);

	for (let i = 1; i <= 10; i++) {
		await redo();
		await expect.poll(() => viewer.state()).toEqual(states[i]);
	}
	await redo();
	expect(await viewer.state()).toEqual(states[10]);
});
