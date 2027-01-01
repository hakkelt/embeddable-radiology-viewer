/**
 * Installs the built packages the way a user would, outside this workspace, and
 * checks that a viewer draws. A dependency nobody declared is invisible in here,
 * where something else has usually installed it already.
 *
 *   node scripts/clean-install.mjs npm      after `pnpm build`
 *   node scripts/clean-install.mjs python   after `pnpm --filter @kvaderjs/ui build:widget`
 */
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(tmpdir(), "kvader-install-"));
const run = (cmd, args, cwd, env = {}) =>
	execFileSync(cmd, args, {
		cwd,
		stdio: "inherit",
		env: { ...process.env, ...env },
	});

const APP = {
	"index.html": `<!doctype html>
<style>.v, kvader-viewer { display: block; width: 400px; height: 300px }</style>
<kvader-viewer id="plain"></kvader-viewer><div id="react"></div><div id="vue"></div>
<script type="module" src="/main.ts"></script>
`,
	"main.ts": `import { inlineSourceFromTyped, type VolumeMeta } from "@kvaderjs/core";
import { KvaderViewer as ReactViewer } from "@kvaderjs/react";
import "@kvaderjs/ui";
import type { KvaderViewerElement } from "@kvaderjs/ui";
import { KvaderViewer as VueViewer } from "@kvaderjs/vue";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { createApp, h } from "vue";

const n = 24;
const meta: VolumeMeta = {
	dims: [n, n, n],
	spacing: [1, 1, 1],
	extra: [],
	dtype: "float32",
	valueRanges: { magnitude: { lower: 0, upper: 1 } },
};
const samples = Float32Array.from({ length: n ** 3 }, (_, i) => (i % n) / n);
const source = () => inlineSourceFromTyped(meta, samples);

const plain = document.getElementById("plain") as KvaderViewerElement;
void plain.setSource(source());
createRoot(document.getElementById("react") as HTMLElement).render(
	createElement(ReactViewer, { source: source(), className: "v" }),
);
createApp({ render: () => h(VueViewer, { source: source(), class: "v" }) }).mount("#vue");
`,
	"tsconfig.json": JSON.stringify({
		compilerOptions: {
			target: "ES2022",
			module: "ESNext",
			moduleResolution: "bundler",
			lib: ["ES2022", "DOM", "DOM.Iterable"],
			strict: true,
			noEmit: true,
			skipLibCheck: true,
			types: [],
		},
		include: ["main.ts"],
	}),
	"vite.config.js": `export default { build: { target: "es2022" }, worker: { format: "es" } };\n`,
};

async function npm() {
	const tarballs = {};
	for (const name of ["core", "ui", "react", "vue"]) {
		const out = join(work, "tarballs", name);
		mkdirSync(out, { recursive: true });
		run(
			"pnpm",
			["pack", "--pack-destination", out],
			join(root, "packages", name),
		);
		tarballs[`@kvaderjs/${name}`] = `file:${join(out, readdirSync(out)[0])}`;
	}
	const app = join(work, "app");
	mkdirSync(app);
	for (const [file, text] of Object.entries(APP))
		writeFileSync(join(app, file), text);
	writeFileSync(
		join(app, "package.json"),
		JSON.stringify({
			private: true,
			type: "module",
			dependencies: {
				...tarballs,
				react: "^19",
				"react-dom": "^19",
				vue: "^3.5",
			},
			devDependencies: {
				"@types/react": "^19",
				"@types/react-dom": "^19",
				typescript: "^5.7",
				vite: "^6",
			},
			// The packages depend on each other by version, which is not published yet.
			pnpm: { overrides: tarballs, onlyBuiltDependencies: ["esbuild"] },
		}),
	);
	run("pnpm", ["install", "--ignore-workspace"], app);
	run("pnpm", ["exec", "tsc"], app);
	run("pnpm", ["exec", "vite", "build"], app);

	const require = createRequire(join(root, "apps/playground/package.json"));
	const { chromium } = require("@playwright/test");
	const { createServer, preview } = await import(
		createRequire(join(app, "package.json")).resolve("vite")
	);
	// The production build and the dev server resolve packages differently.
	const built = await preview({ root: app, preview: { port: 0 } });
	const dev = await (
		await createServer({ root: app, server: { port: 0 } })
	).listen();
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH,
	});
	try {
		for (const [name, server] of Object.entries({ built, dev }))
			await expectDrawn(browser, name, server.resolvedUrls.local[0]);
	} finally {
		await browser.close();
		await dev.close();
		await new Promise((done) => built.httpServer.close(done));
	}
}

async function expectDrawn(browser, name, url) {
	const page = await browser.newPage();
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto(url);
	try {
		await page.waitForFunction(
			() => {
				const viewers = [...document.querySelectorAll("kvader-viewer")];
				return (
					viewers.length === 3 &&
					viewers.every((v) => {
						if (!v.currentController) return false;
						const { data } = v.getComposedFrame();
						return data.some((value, i) => i % 4 === 0 && value > 128);
					})
				);
			},
			undefined,
			{ timeout: 60_000, polling: 500 },
		);
	} catch (cause) {
		throw new Error(`${name}: not every viewer drew. ${errors.join("\n")}`, {
			cause,
		});
	}
	if (errors.length) throw new Error(`${name}: ${errors.join("\n")}`);
	console.log(`${name}: the element, React and Vue all draw`);
	await page.close();
}

function python() {
	const bin = (venv, tool) => join(venv, "bin", tool);
	const build = join(work, "build");
	run("python3", ["-m", "venv", build], work);
	run(bin(build, "python"), ["-m", "pip", "install", "-q", "build"], work);
	for (const [pkg, project] of [
		["notebook-py", "kvader"],
		["server", "kvader_server"],
	]) {
		const dist = join(work, "dist", pkg);
		// Builds the wheel from the sdist, so the sdist has to be complete.
		run(
			bin(build, "python"),
			["-m", "build", "--outdir", dist, join(root, "packages", pkg)],
			work,
			{ KVADER_SKIP_JS_BUILD: "1" },
		);
		const wheel = readdirSync(dist).find((f) => f.endsWith(".whl"));
		const venv = join(work, `venv-${pkg}`);
		run("python3", ["-m", "venv", venv], work);
		// First without the test tools: they could bring in what we forgot to declare.
		run(
			bin(venv, "python"),
			["-m", "pip", "install", "-q", join(dist, wheel)],
			work,
		);
		run(bin(venv, "python"), ["-c", `import ${project}`], work);
		run(
			bin(venv, "python"),
			["-m", "pip", "install", "-q", `${join(dist, wheel)}[dev]`],
			work,
		);
		// The tests, against the installed copy rather than the source tree.
		const tests = join(work, "tests", pkg);
		cpSync(join(root, "packages", pkg, "tests"), tests, { recursive: true });
		run(bin(venv, "python"), ["-m", "pytest", "-q", tests], work);
	}
}

const tasks = { npm, python };
const chosen = process.argv[2] ? [process.argv[2]] : Object.keys(tasks);
try {
	for (const name of chosen) await tasks[name]();
} finally {
	rmSync(work, { recursive: true, force: true });
}
