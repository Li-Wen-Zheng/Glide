import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT_DIR = path.join(ROOT, "build");
const PORT = Number(process.env.PORT || 3100);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
};

const serveOnly = process.argv.includes("--serve-only");
const buildOnly = process.argv.includes("--build-only");

const RENDER_DEFAULTS = {
  chromiumOptions: { flags: [], features: [], blinkFeatures: [] },
  jpegQuality: 92,
  scale: 1,
  logLevel: "info",
  codec: "h264",
  crf: 18,
  concurrency: 4,
  minConcurrency: 1,
  muted: false,
  maxConcurrency: 8,
  stillImageFormat: "png",
  videoImageFormat: "jpeg",
  audioCodec: "aac",
  enforceAudioTrack: false,
  proResProfile: null,
  x264Preset: "medium",
  gopSize: null,
  pixelFormat: "yuv420p",
  audioBitrate: "256k",
  videoBitrate: null,
  encodingBufferSize: null,
  encodingMaxRate: null,
  userAgent: null,
  everyNthFrame: 1,
  numberOfGifLoops: null,
  delayRenderTimeout: 30000,
  disableWebSecurity: false,
  openGlRenderer: null,
  ignoreCertificateErrors: false,
  mediaCacheSizeInBytes: null,
  preferredEffectBackend: "auto",
  offthreadVideoCacheSizeInBytes: null,
  offthreadVideoThreads: null,
  headless: true,
  colorSpace: "default",
  multiProcessOnLinux: true,
  darkMode: true,
  beepOnFinish: false,
  repro: false,
  forSeamlessAacConcatenation: false,
  metadata: null,
  hardwareAcceleration: "if-possible",
  chromeMode: "headless-shell",
  publicLicenseKey: null,
  outputLocation: null,
  allowHtmlInCanvas: false,
  sampleRate: 48000,
  configFileRenderDefaults: null,
  sharedMemoryCapture: null,
};

const AUTO_SAVE_BRIDGE = `<script>
(() => {
  const orig = URL.createObjectURL.bind(URL);
  let saving = false;
  URL.createObjectURL = function (obj) {
    const url = orig(obj);
    if (!saving && obj instanceof Blob && obj.size > 500000) {
      saving = true;
      fetch("/api/save-render", { method: "POST", body: obj })
        .then((r) => r.json())
        .then((d) => {
          const el = document.createElement("div");
          el.id = "glide-save-status";
          el.textContent = d.ok
            ? "SAVED_MP4 " + d.path + " (" + (d.bytes / 1048576).toFixed(2) + " MB)"
            : "SAVE_ERROR " + d.error;
          el.style.cssText =
            "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:999999;background:#1c1f26;color:#f1c25e;padding:10px 20px;border-radius:10px;font:700 14px monospace;border:2px solid #d9a441;";
          document.body.appendChild(el);
        })
        .catch((err) => {
          saving = false;
          console.error("save-render failed:", err);
        });
    }
    return url;
  };
})();
</script>
</body>`;

async function main() {
  if (!serveOnly) {
    console.log("Bundling static Remotion Studio to build/...");
    await bundle({
      entryPoint: path.join(ROOT, "src", "index.ts"),
      outDir: OUT_DIR,
      rootDir: ROOT,
      publicDir: path.join(ROOT, "public"),
      rspack: true,
      renderDefaults: RENDER_DEFAULTS,
      onProgress: (p) => {
        if (p === 100 || p % 25 === 0) {
          console.log(`  bundle ${p}%`);
        }
      },
    });
    console.log(`Built static Studio -> ${OUT_DIR}`);
  }

  if (buildOnly) return;

  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${PORT}`);
    const pathname = decodeURIComponent(reqUrl.pathname);

    if (req.method === "POST" && pathname === "/api/save-render") {
      const target = path.join(ROOT, "out", "glide-promo.mp4");
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const ws = fs.createWriteStream(target);
      let bytes = 0;
      req.on("data", (chunk) => {
        bytes += chunk.length;
      });
      req.pipe(ws);
      ws.on("finish", () => {
        const mb = (bytes / (1024 * 1024)).toFixed(2);
        console.log(`Saved rendered MP4 -> ${target} (${mb} MB)`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, path: target, bytes }));
      });
      ws.on("error", (err) => {
        res.writeHead(500, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      });
      return;
    }

    let filePath = path.join(OUT_DIR, pathname === "/" ? "index.html" : pathname);

    if (!filePath.startsWith(OUT_DIR)) {
      res.writeHead(403);
      res.end("Forbidden");
      return;
    }

    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(OUT_DIR, "index.html");
    }

    const ext = path.extname(filePath).toLowerCase();
    if (ext === ".html") {
      const html = fs
        .readFileSync(filePath, "utf8")
        .replace("</body>", AUTO_SAVE_BRIDGE);
      const buf = Buffer.from(html, "utf8");
      res.writeHead(200, {
        "Content-Type": MIME[".html"],
        "Content-Length": buf.length,
        "Cache-Control": "no-store",
      });
      res.end(buf);
      return;
    }

    const stat = fs.statSync(filePath);
    const mime = MIME[ext] || "application/octet-stream";

    // Support HTTP Range requests so browser audio playback/scrubbing works smoothly
    const range = req.headers.range;
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Number(m[2]) : stat.size - 1;
        res.writeHead(206, {
          "Content-Type": mime,
          "Content-Range": `bytes ${start}-${end}/${stat.size}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": stat.size,
      "Accept-Ranges": "bytes",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Studio preview running at http://127.0.0.1:${PORT}/GlidePromo`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
