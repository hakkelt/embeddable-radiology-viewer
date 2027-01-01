import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { expect, type Locator, type Page } from "@playwright/test";

/** What the tests in live notebooks share. */
const PACKAGE = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../../packages/notebook-py",
);
export const JUPYTER = path.join(PACKAGE, ".venv/bin/jupyter");
export const TOKEN = "kvader-test";

export const answers = (url: string, timeout = 60_000) =>
	expect
		.poll(
			() =>
				fetch(url).then(
					(r) => r.ok,
					() => false,
				),
			{ timeout },
		)
		.toBe(true);

/** JupyterLab on the notebooks in `folder`; its settings go to `folder`-config. */
export async function startLab(
	folder: string,
	port: number,
	env: Record<string, string> = {},
): Promise<ChildProcess> {
	// No "would you like to get news" box over the notebook.
	mkdirSync(`${folder}-config/labconfig`, { recursive: true });
	writeFileSync(
		`${folder}-config/labconfig/page_config.json`,
		JSON.stringify({
			disabledExtensions: {
				"@jupyterlab/apputils-extension:announcements": true,
			},
		}),
	);
	const server = spawn(
		JUPYTER,
		[
			"lab",
			"--no-browser",
			"--allow-root",
			`--port=${port}`,
			"--ServerApp.port_retries=0",
			"--LabApp.expose_app_in_browser=True",
			`--IdentityProvider.token=${TOKEN}`,
			`--ServerApp.root_dir=${folder}`,
		],
		{
			stdio: "ignore",
			env: { ...process.env, JUPYTER_CONFIG_DIR: `${folder}-config`, ...env },
		},
	);
	await answers(`http://localhost:${port}/api?token=${TOKEN}`);
	return server;
}

export async function openNotebook(page: Page, port: number) {
	await page.goto(
		`http://localhost:${port}/lab/tree/live.ipynb?token=${TOKEN}`,
	);
	// JupyterLab drops a cell that is run before the notebook has its kernel.
	await expect
		.poll(
			() =>
				page.evaluate(() => {
					const context = (window as any).jupyterapp?.shell.currentWidget
						?.sessionContext;
					return context?.isReady && context.session?.kernel?.connectionStatus;
				}),
			{ timeout: 60_000 },
		)
		.toBe("connected");
}

/** A fingerprint of the picture; empty while there is none. */
export const picture = (viewer: Locator) =>
	viewer.evaluate((host) => {
		const canvas = host.shadowRoot?.querySelector("canvas");
		const data = canvas
			?.getContext("2d")
			?.getImageData(0, 0, canvas.width, canvas.height).data;
		if (!data) return "";
		let hash = 0;
		let lit = 0;
		for (let i = 0; i < data.length; i += 4) {
			if (data[i] > 20) lit++;
			hash = (hash * 31 + data[i]) | 0;
		}
		return lit > 100 ? String(hash) : "";
	});
