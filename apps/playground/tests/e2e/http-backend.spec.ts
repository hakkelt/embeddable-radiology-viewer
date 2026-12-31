import { expect, test } from "@playwright/test";
import { ViewerHandle } from "../support/viewer";

/**
 * The reference FastAPI backend, started as a second
 * `webServer`. Half of these talk to the wire directly (the contract) and half
 * drive the viewer against it (the contract as used).
 */
test.describe.configure({ mode: "serial" });

const BACKEND = "http://127.0.0.1:8199";

test("the meta endpoint returns a VolumeMeta", async ({ request }) => {
	const res = await request.get(`${BACKEND}/v1/volumes/mese`);
	expect(res.ok()).toBe(true);
	const meta = await res.json();

	expect(meta.dims).toHaveLength(3);
	expect(meta.spacing).toHaveLength(3);
	expect(Array.isArray(meta.extra)).toBe(true);
	expect(meta.extra[0].name).toBe("echo");
	expect(typeof meta.dtype).toBe("string");
	expect(meta.valueRanges).toBeTruthy();
});

test("a slab is addressed by axis name and z", async ({ request }) => {
	const meta = await (await request.get(`${BACKEND}/v1/volumes/mese`)).json();
	const [x, y] = meta.dims;

	const one = await request.get(
		`${BACKEND}/v1/volumes/mese/slab?sel.echo=2&z=12`,
	);
	expect(one.ok()).toBe(true);
	// Non-complex slabs are float32 on the wire, whatever the source dtype.
	expect((await one.body()).byteLength).toBe(x * y * 4);

	const range = await request.get(
		`${BACKEND}/v1/volumes/mese/slab?sel.echo=2&z=0-31`,
	);
	expect((await range.body()).byteLength).toBe(x * y * 32 * 4);
});

test("repr selects a server-side projection on a complex volume", async ({
	request,
}) => {
	const meta = await (await request.get(`${BACKEND}/v1/volumes/raw`)).json();
	const [x, y] = meta.dims;
	const sel = "sel.echo=0&sel.channel=0";

	const complex = await request.get(
		`${BACKEND}/v1/volumes/raw/slab?${sel}&z=4`,
	);
	// Interleaved [re, im]: two float32 per voxel.
	expect((await complex.body()).byteLength).toBe(x * y * 8);

	const projected = await request.get(
		`${BACKEND}/v1/volumes/raw/slab?${sel}&z=4&repr=phase`,
	);
	expect((await projected.body()).byteLength).toBe(x * y * 4);
});

test("a bad axis name or index is a 400, not a silent index 0", async ({
	request,
}) => {
	const badAxis = await request.get(
		`${BACKEND}/v1/volumes/mese/slab?sel.nosuchaxis=1&z=0`,
	);
	expect(badAxis.status()).toBe(400);

	const badIndex = await request.get(
		`${BACKEND}/v1/volumes/mese/slab?sel.echo=99&z=0`,
	);
	expect(badIndex.status()).toBe(400);

	const badRepr = await request.get(
		`${BACKEND}/v1/volumes/mese/slab?sel.echo=0&z=0&repr=banana`,
	);
	expect(badRepr.status()).toBe(400);
});

test("HEAD reports the slab size before the body is fetched", async ({
	request,
}) => {
	const meta = await (await request.get(`${BACKEND}/v1/volumes/ct`)).json();
	const [x, y] = meta.dims;
	const head = await request.head(`${BACKEND}/v1/volumes/ct/slab?z=10`);
	expect(head.ok()).toBe(true);
	expect(Number(head.headers()["content-length"])).toBe(x * y * 4);
});

test("gzip is negotiated with the standard header, not a bespoke one", async ({
	request,
}) => {
	const res = await request.get(`${BACKEND}/v1/volumes/ct`, {
		headers: { "Accept-Encoding": "gzip" },
	});
	expect(res.ok()).toBe(true);
	const headers = res.headers();
	// Whatever the server chooses, it says so in `content-encoding` and invents
	// no encoding header of its own.
	for (const key of Object.keys(headers))
		expect(key.toLowerCase()).not.toMatch(/^x-.*encoding/);
});

test("the viewer renders a volume served over HTTP", async ({ page }) => {
	const viewer = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
		transport: "http",
		remote: "ct",
	});
	expect((await viewer.stats("axial")).variance).toBeGreaterThan(1);
});

test("an extra-axis switch over HTTP asks for the named index", async ({
	page,
}) => {
	const urls: string[] = [];
	page.on("request", (req) => {
		if (req.url().includes("/slab")) urls.push(req.url());
	});

	const viewer = await ViewerHandle.open(page, {
		volume: "cplx-nd",
		layout: "single",
		transport: "http",
		remote: "mese",
	});
	const echo = viewer.toolbar.axisInput("echo");
	await echo.fill("3");
	await echo.dispatchEvent("change");
	await expect.poll(async () => (await viewer.selection()).echo).toBe(3);

	expect(urls.some((u) => u.includes("sel.echo=3"))).toBe(true);
});

test("a source that projects for us is asked again on a switch", async ({
	page,
}) => {
	const urls: string[] = [];
	page.on("request", (r) => urls.push(r.url()));
	const viewer = await ViewerHandle.open(page, {
		volume: "cplx",
		layout: "single",
		transport: "http",
		remote: "raw",
		projects: "1",
	});
	const before = (await viewer.stats("axial")).hash;
	await viewer.toolbar.representationSelect.selectOption("real");
	await expect
		.poll(async () => (await viewer.stats("axial")).hash)
		.not.toBe(before);
	expect(urls.some((u) => u.includes("repr=real"))).toBe(true);
});

test("two viewers against one backend do not clobber each other", async ({
	page,
}) => {
	const a = await ViewerHandle.open(page, {
		volume: "ct",
		layout: "single",
		transport: "http",
		remote: "ct",
		viewers: "2",
		volume2: "ct",
	});
	const b = new ViewerHandle(page, 1);
	await b.ready();

	expect((await a.stats("axial")).variance).toBeGreaterThan(1);
	expect((await b.stats("axial")).variance).toBeGreaterThan(1);
});

test("a server error surfaces, and a retry then works", async ({ page }) => {
	// The documented contract: a failed meta is not cached, so it is the *next*
	// attempt that retries. The failure itself must be visible rather than a
	// blank canvas.
	let attempts = 0;
	await page.route("**/v1/volumes/ct", async (route) => {
		if (attempts++ === 0) return route.fulfill({ status: 500, body: "boom" });
		return route.continue();
	});

	await page.goto(
		"/examples/fixture/index.html?volume=ct&layout=single&transport=http&remote=ct",
	);
	const viewer = new ViewerHandle(page);
	expect(await viewer.readyError()).toContain("500");
	await expect(page.locator("#status")).toContainText("error");

	// The host retries with a fresh source and gets its picture.
	await page.evaluate(async () => {
		// biome-ignore lint/suspicious/noExplicitAny: page factory reach-in
		const w = window as any;
		await w.__kvader.viewers[0].setSource(w.__kvaderMakeSource());
	});
	await expect
		.poll(async () => (await viewer.stats("axial")).variance, {
			timeout: 30_000,
		})
		.toBeGreaterThan(1);
	expect(attempts).toBeGreaterThan(1);
});
