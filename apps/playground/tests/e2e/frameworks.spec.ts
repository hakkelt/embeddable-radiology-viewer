import { test } from "@playwright/test";

/**
 * Spec §11, phase 4 — the React, Vue and Angular wrappers in a real app.
 *
 * Prerequisite not met: `packages/{react,vue,angular}` ship the adapters and a
 * custom-elements manifest, but there is no minimal app per framework for the
 * suite to serve. Until those exist (one Vite app each, added to the
 * playground's build inputs, plus an SSR entry to prove the element is never
 * touched on the server), there is nothing here to drive — and a spec that
 * quietly asserts nothing is worse than one that says why.
 *
 * §15.5 (wrapper types match the manifest) is a build-time check, not a
 * Playwright one; it belongs in the packages' own typecheck.
 */
test.fixme("Angular: property binding, events and change detection", async () => {
	// Needs apps/framework-angular.
});

test.fixme("React 19: object props set as properties, no StrictMode leak", async () => {
	// Needs apps/framework-react.
});

test.fixme("Vue: isCustomElement compilation and reactive updates", async () => {
	// Needs apps/framework-vue.
});

test.fixme("SSR: each app renders on the server and hydrates client-only", async () => {
	// Needs an SSR entry per framework app.
});
