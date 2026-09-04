import type * as cornerstone from "@cornerstonejs/core";

declare global {
	interface Window {
		/** Test harness surface for the framework example apps (spec §11/§15). */
		// biome-ignore lint/suspicious/noExplicitAny: deliberately loose test seam
		__fw: any;
		__cornerstone: typeof cornerstone;
	}
}
