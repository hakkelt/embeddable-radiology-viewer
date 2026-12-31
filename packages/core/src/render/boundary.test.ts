/// <reference types="vite/client" />
import { expect, it } from "vitest";

const files = import.meta.glob("../**/*.ts", {
	query: "?raw",
	import: "default",
	eager: true,
}) as Record<string, string>;

it("only src/render imports cornerstone or vtk", () => {
	const paths = Object.keys(files);
	expect(paths.length).toBeGreaterThan(20);
	const offenders = paths.filter(
		(path) =>
			path.startsWith("../") &&
			/(from|import)\s*\(?\s*["'](@cornerstonejs|@kitware)\//.test(files[path]),
	);
	expect(offenders).toEqual([]);
});
