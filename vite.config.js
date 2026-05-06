import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function contentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const map = {
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".glb": "model/gltf-binary",
    ".gltf": "model/gltf+json",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
  };
  return map[ext] ?? "application/octet-stream";
}

export default defineConfig({
  build: {
    // Keep Vite's hashed JS/CSS out of `dist/assets/` so game files can live there.
    assetsDir: "static",
  },
  plugins: [
    {
      name: "serve-root-assets",
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const rawUrl = req.url?.split("?")[0] ?? "";
          let pathname = rawUrl;
          try {
            pathname = decodeURIComponent(rawUrl);
          } catch {
            next();
            return;
          }

          const prefix = "/assets/";
          if (!pathname.startsWith(prefix)) {
            next();
            return;
          }

          const assetsRoot = path.resolve(__dirname, "assets");
          const rel = pathname.slice(prefix.length);
          const abs = path.resolve(assetsRoot, rel);
          const relCheck = path.relative(assetsRoot, abs);
          if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
            next();
            return;
          }

          fs.stat(abs, (err, st) => {
            if (err || !st.isFile()) {
              next();
              return;
            }
            res.setHeader("Content-Type", contentType(abs));
            fs.createReadStream(abs).pipe(res);
          });
        });
      },
      writeBundle() {
        const srcDir = path.resolve(__dirname, "assets");
        const destDir = path.resolve(__dirname, "dist", "assets");
        if (!fs.existsSync(srcDir)) return;
        fs.mkdirSync(destDir, { recursive: true });
        fs.cpSync(srcDir, destDir, { recursive: true });
      },
    },
  ],
});
