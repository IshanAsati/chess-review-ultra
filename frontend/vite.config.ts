import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Vite dev middleware treats dynamic .mjs requests under /public as source
 * modules and refuses to serve them. ONNX Runtime dynamically imports its
 * wasm loader from /ort/, so serve those two public loader files raw first.
 */
function serveOrtLoaderMjs(): Plugin {
  const handle = (
    publicDir: string,
    req: { url?: string },
    res: {
      setHeader: (key: string, value: string) => void;
      end: (chunk?: unknown) => void;
    },
    next: () => void,
  ) => {
    const urlPath = (req.url ?? '').split('?')[0];
    if (urlPath.startsWith('/ort/') && urlPath.endsWith('.mjs')) {
      const filePath = path.resolve(publicDir, urlPath.slice(1));
      if (
        filePath.startsWith(path.resolve(publicDir) + path.sep) &&
        fs.existsSync(filePath)
      ) {
        res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
        res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(fs.readFileSync(filePath));
        return;
      }
    }
    next();
  };

  return {
    name: 'serve-ort-loader-mjs',
    configureServer(server) {
      server.middlewares.use((req, res, next) =>
        handle(server.config.publicDir, req, res, next),
      );
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) =>
        handle(server.config.publicDir, req, res, next),
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), serveOrtLoaderMjs()],
  worker: {
    format: 'es',
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('/react-dom/') || id.includes('/react/')) return 'react-vendor';
            if (id.includes('/chess.js/') || id.includes('/chessground/')) return 'chess-vendor';
            if (id.includes('/lucide-react/')) return 'icons-vendor';
            if (id.includes('/onnxruntime-web/')) return 'ort-vendor';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
});
