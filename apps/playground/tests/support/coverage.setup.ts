import { COVERAGE, report } from "./coverage";

/** Drops the data of an earlier run, and writes the report once every test is done. */
export default async function setup() {
	if (!COVERAGE) return;
	await report().cleanCache();
	return async () => {
		await report().generate();
	};
}
