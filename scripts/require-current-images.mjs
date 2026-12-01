#!/usr/bin/env node
// Fails a CLI release that would ship images older than the code they are built
// from.
//
//   node scripts/require-current-images.mjs <candidate revision> <release revision>
//
// The release may reuse the candidate's images unless a file that differs between
// the two revisions affects an image, by the same rule that selects image builds.

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { selectAffected } from "./affected-builds.mjs";

export const imageChanges = (changedFiles) =>
  changedFiles
    .map((file) => ({ file, images: selectAffected([file]).images }))
    .filter(({ images }) => images.length > 0);

// Compares the two trees directly, so changes present on only the candidate's
// side count too.
const changedBetween = (candidate, release) =>
  execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", candidate, release],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [candidate, release] = process.argv.slice(2);
  if (!candidate || !release) {
    throw new Error(
      "Usage: require-current-images.mjs <candidate revision> <release revision>",
    );
  }

  const changes = imageChanges(changedBetween(candidate, release));
  if (changes.length === 0) {
    console.log(`Images built at ${candidate} are current for ${release}.`);
  } else {
    const details = changes
      .map(({ file, images }) => `- ${file} (${images.join(", ")})`)
      .join("\n");
    console.error(
      `Images built at ${candidate} cannot ship with ${release}. These changes affect them:\n${details}\nBuild the images again.`,
    );
    process.exitCode = 1;
  }
}
