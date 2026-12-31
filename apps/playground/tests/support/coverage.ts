import { fileURLToPath } from "node:url";
import MCR from "monocart-coverage-reports";

/**
 * Coverage of the packages' TypeScript, as the browser tests exercise it. Set
 * `COVERAGE=1` to collect it; the report is `coverage/lcov.info`.
 */
export const COVERAGE = !!process.env.COVERAGE;

const root = fileURLToPath(new URL("../../../../", import.meta.url));

export const report = () =>
	MCR({
		name: "browser tests",
		outputDir: `${root}apps/playground/coverage`,
		reports: ["lcovonly", "console-summary"],
		logging: "error",
		entryFilter: (entry: { url: string }) =>
			/\/packages\/(core|ui|react|vue)\/dist\/index\.js/.test(entry.url),
		// The source maps name files relative to their package.
		sourcePath: (path: string, info: { distFile?: string }) =>
			`${/packages\/\w+\//.exec(info.distFile ?? "")?.[0] ?? ""}${path}`,
	});
