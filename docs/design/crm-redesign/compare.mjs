// Compares two PNGs of the same region.
//   node docs/design/crm-redesign/compare.mjs <actual.png> <reference.png> [diff.png]
// A pixel counts as changed when any color channel differs by more than 8 of 255.
// Passes when the sizes match and at most 0.02% of pixels changed.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { PNG } from "pngjs";

export const CHANNEL_TOLERANCE = 8;
export const MAX_CHANGED_RATIO = 0.0002;

export const compareImages = (actualBuffer, referenceBuffer) => {
  const actual = PNG.sync.read(actualBuffer);
  const reference = PNG.sync.read(referenceBuffer);
  const { width, height } = reference;
  if (actual.width !== width || actual.height !== height) {
    return {
      pass: false,
      reason: `size ${actual.width}x${actual.height}, expected ${width}x${height}`,
    };
  }
  const diff = new PNG({ width, height });
  let changed = 0;
  for (let i = 0; i < reference.data.length; i += 4) {
    const isChanged = [0, 1, 2].some(
      (c) =>
        Math.abs(actual.data[i + c] - reference.data[i + c]) >
        CHANNEL_TOLERANCE,
    );
    if (isChanged) changed += 1;
    const faded = 200 + Math.round(reference.data[i] * 0.2);
    diff.data.set(
      isChanged ? [220, 0, 60, 255] : [faded, faded, faded, 255],
      i,
    );
  }
  const ratio = changed / (width * height);
  return {
    pass: ratio <= MAX_CHANGED_RATIO,
    reason: `${(ratio * 100).toFixed(3)}% of pixels changed`,
    diff: PNG.sync.write(diff),
  };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [actualPath, referencePath, diffPath] = process.argv.slice(2);
  if (!actualPath || !referencePath) {
    console.error("Usage: compare.mjs <actual.png> <reference.png> [diff.png]");
    process.exit(2);
  }
  const { pass, reason, diff } = compareImages(
    readFileSync(actualPath),
    readFileSync(referencePath),
  );
  if (diffPath && diff) writeFileSync(diffPath, diff);
  process.stdout.write(`${pass ? "MATCH" : "DIFFERENT"}: ${reason}\n`);
  process.exit(pass ? 0 : 1);
}
