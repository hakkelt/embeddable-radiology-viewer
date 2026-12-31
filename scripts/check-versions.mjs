/**
 * Every package is released together under one version. With a tag as argument
 * (`v1.2.3`), the tag has to match too, and the changelog needs its section.
 */
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const versions = {};
for (const name of ["core", "ui", "react", "vue", "angular"]) {
	const path = `packages/${name}/package.json`;
	versions[path] = JSON.parse(read(path)).version;
}
for (const [path, pattern] of [
	["packages/notebook-py/pyproject.toml", /^version = "(.+)"/m],
	["packages/notebook-py/src/kvader/__init__.py", /^__version__ = "(.+)"/m],
	["packages/server/pyproject.toml", /^version = "(.+)"/m],
	["packages/notebook-jl/Project.toml", /^version = "(.+)"/m],
])
	versions[path] = read(path).match(pattern)?.[1];

const tag = process.argv[2];
const expected = tag
	? tag.replace(/^v/, "")
	: versions["packages/core/package.json"];
const wrong = Object.entries(versions).filter(([, v]) => v !== expected);
for (const [path, v] of wrong)
	console.error(`${path}: ${v}, expected ${expected}`);
const undocumented = tag && !read("CHANGELOG.md").includes(`\n## ${expected}`);
if (undocumented) console.error(`CHANGELOG.md has no section "## ${expected}"`);
if (wrong.length || undocumented) process.exit(1);
console.log(`all packages are at ${expected}`);
