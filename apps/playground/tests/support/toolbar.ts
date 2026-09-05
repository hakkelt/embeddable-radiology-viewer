import type { Locator } from "@playwright/test";
import type { PrimaryToolId } from "@volview/core";
import type { ToolbarGroupName } from "@volview/ui";

// The group and tool vocabularies are the shipped ones, not a copy: a spec that
// asks for a group the toolbar no longer renders should fail to compile.
export type GroupName = ToolbarGroupName;
export type ToolId = PrimaryToolId;

/**
 * Locators for the toolbar's documented test hooks (§1.3). Nothing here knows
 * about the toolbar's internal element names: a group is `[data-group=…]`, a
 * tool is `[data-tool=…]`, everything else is `[data-role=…]`, and those three
 * are public API carried in the custom-elements manifest.
 */
export class ToolbarHandle {
	constructor(private readonly root: Locator) {}

	get element(): Locator {
		return this.root.locator("volume-toolbar");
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
		return this.root.locator(`input[data-axis="${axis}"]`);
	}

	get representationSelect(): Locator {
		return this.root.locator('[data-group="signal"] select');
	}

	get layoutSelect(): Locator {
		return this.role("layout");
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

	get compareToggle(): Locator {
		return this.group("compare").locator("button").first();
	}

	/** One `<summary>` + panel popover, addressed by its `data-role` (e.g. `"bindings-menu"`). */
	popover(role: "bindings-menu" | "export-menu" | "3d-menu"): Locator {
		return this.role(role);
	}

	async openPopover(
		role: "bindings-menu" | "export-menu" | "3d-menu",
	): Promise<void> {
		await this.popover(role).locator("summary").click();
	}

	/** The tool <select> for one mouse input inside the bindings menu (opens it first if closed). */
	bindingSelect(input: "left" | "middle" | "right" | "wheel"): Locator {
		return this.popover("bindings-menu").locator(
			`label[data-input="${input}"] select`,
		);
	}

	/** The camera/voi lock button in the Compare group — 🔒 when locked, 🔓 when unlocked. */
	lockButton(label: "camera" | "voi"): Locator {
		return this.root.locator(`button[data-link="${label}"]`);
	}

	/** The tool id currently holding the primary mouse button, per `aria-pressed`. */
	async activeTool(): Promise<ToolId | null> {
		const pressed = this.root.locator('[data-tool][aria-pressed="true"]');
		if ((await pressed.count()) === 0) return null;
		return (await pressed.first().getAttribute("data-tool")) as ToolId;
	}

	async selectTool(id: ToolId): Promise<void> {
		await this.tool(id).click();
	}
}
