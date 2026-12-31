/**
 * What a published npm package can get wrong without any test noticing: entry
 * points that do not resolve, and types that only some TypeScript settings find.
 * Run after `pnpm build`.
 */
import { spawnSync } from "node:child_process";

const failed = [];
for (const name of ["core", "ui", "react", "vue"]) {
	const cwd = `packages/${name}`;
	for (const args of [
		["publint", "--strict"],
		["attw", "--pack", ".", "--profile", "esm-only"],
	]) {
		const { status } = spawnSync("pnpm", ["exec", ...args], {
			cwd,
			stdio: "inherit",
		});
		if (status !== 0) failed.push(`${name}: ${args[0]}`);
	}
}
if (failed.length) {
	console.error(`\nFailed: ${failed.join(", ")}`);
	process.exit(1);
}
