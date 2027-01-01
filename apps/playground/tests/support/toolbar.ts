import { isMeasureTool, type PrimaryToolId } from "@kvaderjs/core";
import type { ToolbarGroupName } from "@kvaderjs/ui";
import { expect, type Locator } from "@playwright/test";

// The group and tool vocabularies are the shipped ones, not a copy: a spec that
// asks for a group the toolbar no longer renders should fail to compile.
export type GroupName = ToolbarGroupName;
export type ToolId = PrimaryToolId;
export type MenuName =
	| "layout"
	| "tools"
	| "measure"
	| "signal"
	| "axes"
	| "compare"
	| "3d"
	| "export"
	| "more";

/**
 * Locators for the toolbar's documented test hooks. Nothing here knows
 * about the toolbar's internal element names: a group is `[data-group=…]`, a
 * tool is `[data-tool=…]`, everything else is `[data-role=…]`, and those three
 * are public API carried in the custom-elements manifest.
 */
export class ToolbarHandle {
	constructor(private readonly root: Locator) {}

	get element(): Locator {
		return this.root.locator("volume-toolbar");
	}

	/** The bar with the buttons; the element itself has no box. */
	get bar(): Locator {
		return this.role("bar");
	}

	group(name: GroupName): Locator {
		return this.root.locator(`[data-group="${name}"]`);
	}

	tool(id: ToolId): Locator {
		return this.root.locator(`[data-tool="${id}"]`);
	}

	role(name: string): Locator {
		return this.root.locator(`[data-role="${name}"]`);
	}

	/** The index selector for one named extra axis. */
	axisInput(axis: string): Locator {
		return this.root.locator(`input[data-role="axis"][data-axis="${axis}"]`);
	}

	/** Set one named extra axis. `index` counts from 0, the field on screen from 1. */
	async setAxis(axis: string, index: number): Promise<void> {
		const input = this.axisInput(axis);
		// Written straight to the field, which may be inside a closed menu.
		await input.evaluate(
			(el, value) => {
				(el as HTMLInputElement).value = value;
				el.dispatchEvent(new Event("change"));
			},
			String(index + 1),
		);
	}

	get representationSelect(): MenuSelect {
		return new MenuSelect(this, "signal");
	}

	get layoutSelect(): MenuSelect {
		return new MenuSelect(this, "layout");
	}

	get playButton(): Locator {
		return this.role("play");
	}

	get recordButton(): Locator {
		return this.role("record");
	}

	/**
	 * Click the record button via a direct DOM dispatch rather than a
	 * coordinate-based pointer click. The Export popover can float over a 3D
	 * (WebGL volume-rendering) viewport, and some browser/GPU combinations
	 * composite that canvas above ordinary DOM content regardless of z-index
	 * (observed with Chromium's headless GPU backend) — a rendering quirk of
	 * the canvas, not a real actionability problem, so a pointer-based click
	 * can spuriously report the canvas as "intercepting" the click.
	 */
	async clickRecord(): Promise<void> {
		await this.recordButton.evaluate((el) => (el as HTMLElement).click());
	}

	/** The button that opens a menu, and the menu itself. */
	menuButton(name: MenuName): Locator {
		return this.root.locator(`[data-menu="${name}"]`);
	}

	menu(name: MenuName): Locator {
		return this.role(`${name}-menu`);
	}

	async open(name: MenuName): Promise<void> {
		if (await this.menu(name).isVisible()) return;
		await this.menuButton(name).click();
		await expect(this.menu(name)).toBeVisible();
	}

	async close(name: MenuName): Promise<void> {
		if (!(await this.menu(name).isVisible())) return;
		await this.menuButton(name).press("Escape");
		await expect(this.menu(name)).toBeHidden();
	}

	/** Do something in a menu and leave it closed, so it covers no image. */
	async within(name: MenuName, act: () => Promise<unknown>): Promise<void> {
		await this.open(name);
		await act();
		await this.close(name);
	}

	async toggleCompare(): Promise<void> {
		await this.within("compare", () => this.role("compare").click());
	}

	async setFps(fps: number): Promise<void> {
		await this.within("more", async () => {
			const input = this.root.locator('input[aria-label="Frames per second"]');
			await input.fill(String(fps));
			await input.dispatchEvent("change");
		});
	}

	async setLoop(mode: "wrap" | "pingpong" | "once"): Promise<void> {
		await this.within("more", () =>
			this.root.locator('select[aria-label="Loop mode"]').selectOption(mode),
		);
	}

	/** The tool <select> for one mouse input, in the "More" menu. */
	bindingSelect(input: "left" | "middle" | "right" | "wheel"): Locator {
		return this.menu("more").locator(`label[data-input="${input}"] select`);
	}

	/** The camera/voi link checkbox in the Compare menu. */
	lockButton(label: "camera" | "voi"): Locator {
		return this.root.locator(`input[data-link="${label}"]`);
	}

	/** Link or unlink the two sides' cameras or windows. */
	async setLock(label: "camera" | "voi", linked: boolean): Promise<void> {
		await this.within("compare", () =>
			this.lockButton(label).setChecked(linked),
		);
	}

	/** The tool id currently holding the primary mouse button, per `aria-pressed` or `aria-checked`. */
	async activeTool(): Promise<ToolId | null> {
		const pressed = this.root.locator(
			'[data-tool][aria-pressed="true"], [data-tool][aria-checked="true"]',
		);
		if ((await pressed.count()) === 0) return null;
		return (await pressed.first().getAttribute("data-tool")) as ToolId;
	}

	async selectTool(id: ToolId): Promise<void> {
		const inBar = await this.tool(id).evaluate((el) => !el.closest(".panel"));
		if (!inBar) await this.open(isMeasureTool(id) ? "measure" : "tools");
		await this.tool(id).click();
	}
}

/** A menu of alternatives, driven like a `<select>`. */
export class MenuSelect {
	constructor(
		private readonly toolbar: ToolbarHandle,
		private readonly name: "layout" | "signal",
	) {}

	get options(): Locator {
		return this.toolbar.menu(this.name).locator("[data-value]");
	}

	async selectOption(value: string): Promise<void> {
		await this.toolbar.open(this.name);
		await this.toolbar
			.menu(this.name)
			.locator(`[data-value="${value}"]`)
			.click();
	}
}
