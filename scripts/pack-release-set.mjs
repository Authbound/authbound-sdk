// Packs the release set into a directory.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  assertSourceReleaseManifests,
  loadWorkspaceManifests,
  PUBLISHABLE_PACKAGES,
  packageDirectory,
  RELEASE_VERSION,
} from "./release-set.mjs";

const [outputArgument] = process.argv.slice(2);
if (!outputArgument) {
  throw new Error(
    "Usage: node scripts/pack-release-set.mjs <output directory>"
  );
}

assertSourceReleaseManifests(loadWorkspaceManifests());

const outputDirectory = resolve(outputArgument);
mkdirSync(outputDirectory, { recursive: true });

for (const packageName of PUBLISHABLE_PACKAGES) {
  const directory = packageDirectory(packageName);
  const tarball = `authbound-${directory}-${RELEASE_VERSION}.tgz`;
  execFileSync("pnpm", ["pack", "--out", join(outputDirectory, tarball)], {
    cwd: join("packages", directory),
    stdio: "inherit",
  });
}
