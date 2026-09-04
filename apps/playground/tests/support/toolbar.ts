import type { Locator } from "@playwright/test";

export type GroupName =
	| "layout"
	| "manipulation"
	| "measure"
	| "signal"
	| "dimensions"
	| "playback"
	| "compare"
	| "3d"
	| "output"
	| "extra";

export type ToolId =
	| "pan"
	| "zoom"
	| "wwwc"
	| "scroll"
	| "length"
	| "angle"
	| "rect-roi"
	| "ellipse-roi"
	| "probe";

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

	get divider(): Locator {
		return this.role("divider");
	}

	get compareToggle(): Locator {
		return this.group("compare").locator("button").first();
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
