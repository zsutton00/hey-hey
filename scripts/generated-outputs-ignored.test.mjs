import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const coordinator = fs.readFileSync(
  new URL("./generate-contracts.mjs", import.meta.url),
  "utf8",
);
const declaredOutputs = [
  ...coordinator.matchAll(/outputs: \[([^\]]*)\]/g),
].flatMap(([, list]) => [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]));
const generatedPaths = ["generated-contracts.json", ...declaredOutputs];

const git = (...args) =>
  execFileSync("git", args, { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

test("no generated output or record is committed", () => {
  assert.ok(declaredOutputs.length > 20, "declared outputs should be found");
  assert.deepEqual(git("ls-files", "--", ...generatedPaths), []);
});

test("every declared output is ignored", () => {
  // A directory output is probed with a file inside it.
  const probes = generatedPaths.map((output) =>
    /\.(ts|rs|json)$/.test(output) ? output : `${output}/probe.ts`,
  );
  const ignored = new Set(git("check-ignore", "--no-index", ...probes));
  assert.deepEqual(
    probes.filter((probe) => !ignored.has(probe)),
    [],
  );
});
