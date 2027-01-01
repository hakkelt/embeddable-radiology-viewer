import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
	answers,
	JUPYTER,
	openNotebook,
	picture,
	startLab,
} from "../support/notebook";

/**
 * The Julia package in the three notebooks it supports, each live. They bring
 * its HTML to the page, and the questions back to Julia, in three ways.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url));
const LAB = 8887;
const PLUTO = 8888;
const BOOK = 8889;

const CELLS = {
	load: "using Kvader",
	code: "Kvader.store_code()",
	data: `begin
    line(n) = range(-1, 1, n)
    ball = Float32[x^2 + y^2 + z^2 < 0.6 for x in line(32), y in line(32), z in line(8)]
    # A different picture in every frame, and in every representation.
    series = Float32[ball[x, y, z] * (1 + t) + x * t / 32 for x in 1:32, y in 1:32, z in 1:8, t in 0:3]
    wave = ComplexF32[series[x, y, z, t] * cis(y / 8) for x in 1:32, y in 1:32, z in 1:8, t in 1:4]
    nothing
end`,
	kernel: `viewer = Kvader.view(wave; dims=["time"], layout="single", embed=false)`,
	inline: `Kvader.view(series; dims=["time"], layout="single", embed=true)`,
	preview: `Kvader.view(ball; layout="single", embed="preview")`,
};
type Name = keyof typeof CELLS;
const NAMES = Object.keys(CELLS) as Name[];

const julia = (...args: string[]) => [
	`--project=${HERE}`,
	path.join(HERE, "serve.jl"),
	...args,
];

let folder: string;
let server: ChildProcess | undefined;

test.beforeAll(() => {
	test.skip(
		!existsSync(path.join(HERE, "Manifest.toml")),
		"needs Pkg.instantiate() in tests/e2e-julia",
	);
	folder = mkdtempSync(path.join(tmpdir(), "kvader-julia-"));
});

test.afterAll(() => {
	server?.kill();
	if (!folder) return;
	for (const f of [folder, `${folder}-config`])
		rmSync(f, { recursive: true, force: true });
});

/** What has to work wherever the kernel can be asked. */
async function check(viewerIn: (name: Name) => Locator) {
	const kernel = viewerIn("kernel");
	await kernel.scrollIntoViewIfNeeded({ timeout: 120_000 });
	await expect.poll(() => picture(kernel), { timeout: 60_000 }).not.toBe("");
	const first = await picture(kernel);
	await kernel.getByLabel("time index").fill("3");
	await expect.poll(() => picture(kernel)).not.toBe(first);
	const later = await picture(kernel);
	await kernel.getByRole("button", { name: /^Representation/ }).click();
	await kernel.getByRole("menuitemradio", { name: "Phase" }).click();
	await expect.poll(() => picture(kernel)).not.toBe(later);

	const inline = viewerIn("inline");
	await inline.scrollIntoViewIfNeeded();
	await expect.poll(() => picture(inline)).not.toBe("");

	// Half the voxels at first, all of them once Julia has answered.
	const preview = viewerIn("preview");
	await preview.scrollIntoViewIfNeeded();
	await expect.poll(() => picture(preview)).not.toBe("");
	await expect
		.poll(() =>
			preview.evaluate((el) => (el as any).currentController.meta.dims),
		)
		.toEqual([32, 32, 8]);
}

test.describe("JupyterLab", () => {
	test.beforeAll(async () => {
		test.setTimeout(300_000); // Julia compiles first
		test.skip(!existsSync(JUPYTER), "needs packages/notebook-py/.venv");
		const sources = [
			...Object.values(CELLS),
			"print(viewer.state)",
			`Kvader.view(ball; layout="single", embed=true, keep="notebook")`,
		];
		writeFileSync(
			path.join(folder, "live.ipynb"),
			JSON.stringify({
				cells: sources.map((source, i) => ({
					id: `cell-${i}`,
					cell_type: "code",
					source,
					metadata: {},
					outputs: [],
					execution_count: null,
				})),
				metadata: {
					kernelspec: { name: "kvader-julia", display_name: "kvader" },
					language_info: { name: "julia" },
				},
				nbformat: 4,
				nbformat_minor: 5,
			}),
		);
		const env = { JUPYTER_DATA_DIR: `${folder}-config/data` };
		const made = spawnSync("julia", julia("kernel"), {
			env: { ...process.env, ...env },
			encoding: "utf8",
		});
		expect(made.status, made.stderr).toBe(0);
		server = await startLab(folder, LAB, env);
	});

	const cell = (page: Page, i: number) => page.locator(".jp-CodeCell").nth(i);

	async function run(page: Page, i: number) {
		await cell(page, i).locator(".cm-content").click();
		await page.keyboard.press("Control+Enter");
		await expect(cell(page, i).locator(".jp-InputPrompt")).toHaveText(
			/\[\d+\]/,
			{ timeout: 120_000 },
		);
		await expect(
			cell(page, i).locator('[data-mime-type*="error"]'),
		).toHaveCount(0);
	}

	test("viewers draw, ask the kernel, and are saved", async ({ page }) => {
		test.setTimeout(300_000);
		await openNotebook(page, LAB);
		for (const i of NAMES.keys()) await run(page, i);
		await check((name) =>
			cell(page, NAMES.indexOf(name)).locator("kvader-viewer"),
		);
		await run(page, NAMES.length);
		await expect(cell(page, NAMES.length)).toContainText('"phase"');

		// keep="notebook"
		await run(page, NAMES.length + 1);
		const kept = cell(page, NAMES.length + 1).locator("kvader-viewer");
		await kept.scrollIntoViewIfNeeded();
		await expect.poll(() => picture(kept)).not.toBe("");
		await kept.evaluate((el) => (el as any).setPrimaryTool("length"));
		const box = (await kept.boundingBox())!;
		const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
		await page.mouse.move(x - 20, y);
		await page.mouse.down();
		await page.mouse.move(x + 20, y, { steps: 4 });
		await page.mouse.up();
		await expect
			.poll(async () => {
				await page.keyboard.press("Control+s");
				const saved = readFileSync(path.join(folder, "live.ipynb"), "utf8");
				return saved.split("annotationUID").length - 1;
			})
			.toBe(1);
	});
});

test.describe("Pluto", () => {
	const id = (i: number) => `10000000-0000-0000-0000-00000000000${i}`;

	test.beforeAll(async () => {
		test.setTimeout(180_000); // Julia compiles first
		server?.kill();
		const file = path.join(folder, "pluto.jl");
		const sources = [
			`begin\n    import Pkg\n    Pkg.activate(${JSON.stringify(HERE)})\n    using Kvader\nend`,
			...Object.values(CELLS).slice(1),
		];
		writeFileSync(
			file,
			[
				"### A Pluto.jl notebook ###\n# v0.20.0\n",
				"using Markdown\nusing InteractiveUtils\n",
				...sources.map((code, i) => `# ╔═╡ ${id(i)}\n${code}\n`),
				`# ╔═╡ Cell order:\n${sources.map((_, i) => `# ╠═${id(i)}`).join("\n")}\n`,
			].join("\n"),
		);
		server = spawn("julia", julia("pluto", String(PLUTO), file), {
			stdio: "ignore",
		});
		await answers(`http://localhost:${PLUTO}/ping`, 240_000);
	});

	test("viewers draw and ask the notebook", async ({ page }) => {
		test.setTimeout(300_000);
		await page.goto(`http://localhost:${PLUTO}/`);
		await page.locator('a[href*="edit?id="]').first().click();
		const viewerIn = (name: Name) =>
			page
				.locator(`[id="${id(NAMES.indexOf(name))}"]`)
				.locator("kvader-viewer");
		await check(viewerIn);

		// What was changed in it is still there after a reload.
		await page.reload();
		const kernel = viewerIn("kernel");
		await kernel.scrollIntoViewIfNeeded({ timeout: 60_000 });
		await expect(
			kernel.getByRole("button", { name: /^Representation/ }),
		).toContainText("Phase");
	});
});

test.describe("BonitoBook", () => {
	test.beforeAll(async () => {
		test.setTimeout(180_000); // Julia compiles first
		server?.kill();
		const file = path.join(folder, "book.md");
		writeFileSync(
			file,
			Object.values(CELLS)
				.map(
					(code) =>
						`\`\`\`julia (editor=true, logging=false, output=true)\n${code}\n\`\`\`\n`,
				)
				.join("\n"),
		);
		const book = spawn("julia", julia("bonitobook", String(BOOK), file), {
			stdio: ["ignore", "pipe", "ignore"],
		});
		server = book;
		// Not by asking for the page: each time, that starts a new Julia process.
		await new Promise<void>((ready, failed) => {
			book.stdout.on("data", (text) => {
				if (String(text).includes("ready")) ready();
			});
			book.on("exit", () => failed(new Error("BonitoBook did not start")));
		});
	});

	test("viewers draw and ask the book", async ({ page }) => {
		test.setTimeout(300_000);
		await page.goto(`http://localhost:${BOOK}/book`);
		await page.locator(".run-all").click({ timeout: 120_000 });
		const shown = NAMES.filter((n) => !["load", "code", "data"].includes(n));
		await check((name) =>
			page.locator("kvader-viewer").nth(shown.indexOf(name)),
		);
	});
});
