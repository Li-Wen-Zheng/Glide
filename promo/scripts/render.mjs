import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import {
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
const getArg = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
};

const compId = getArg("--id") || "GlidePromo";
const stillsArg = getArg("--stills");
const outArg = getArg("--out") || "out/glide-promo.mp4";
const useRspack = !args.includes("--webpack");

async function main() {
  console.log(`Bundling ${compId} (${useRspack ? "rspack" : "webpack"})...`);
  const serveUrl = await bundle({
    entryPoint: path.join(ROOT, "src", "index.ts"),
    rootDir: ROOT,
    publicDir: path.join(ROOT, "public"),
    rspack: useRspack,
    onProgress: (p) => {
      if (p === 100 || p % 25 === 0) {
        process.stdout.write(`  bundle ${p}%\n`);
      }
    },
  });

  console.log("Selecting composition...");
  const composition = await selectComposition({
    serveUrl,
    id: compId,
  });

  if (stillsArg) {
    const frames = stillsArg
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    const dir = path.resolve(ROOT, getArg("--out") || "out/stills");
    fs.mkdirSync(dir, { recursive: true });
    for (const frame of frames) {
      const file = path.join(dir, `frame-${String(frame).padStart(4, "0")}.png`);
      await renderStill({
        composition,
        serveUrl,
        frame,
        output: file,
        imageFormat: "png",
      });
      console.log(`  still -> ${path.relative(ROOT, file)}`);
    }
    console.log(`Rendered ${frames.length} stills.`);
    return;
  }

  const outputLocation = path.resolve(ROOT, outArg);
  fs.mkdirSync(path.dirname(outputLocation), { recursive: true });
  let lastBucket = -1;

  console.log(
    `Rendering ${composition.id} (${composition.width}x${composition.height} @ ${composition.fps}fps, ${composition.durationInFrames} frames)...`
  );
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    audioCodec: "aac",
    audioBitrate: "256k",
    crf: 18,
    imageFormat: "jpeg",
    jpegQuality: 92,
    outputLocation,
    overwrite: true,
    onProgress: ({ progress, renderedFrames, encodedFrames }) => {
      const bucket = Math.floor(progress * 20);
      if (bucket > lastBucket) {
        lastBucket = bucket;
        console.log(
          `  render ${Math.round(progress * 100)}% (rendered ${renderedFrames}, encoded ${encodedFrames})`
        );
      }
    },
  });

  const sizeMb = (fs.statSync(outputLocation).size / (1024 * 1024)).toFixed(2);
  console.log(`Done -> ${outputLocation} (${sizeMb} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
