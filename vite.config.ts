import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

/**
 * Keeps production HTML CSP strict (`script-src 'self'`), while allowing Vite's
 * inline React Refresh preamble and HMR WebSocket during `vite dev`.
 */
function devCspPlugin(): Plugin {
  return {
    name: 'dawreel-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(
        /content="default-src 'none'[^"]*"/,
        `content="default-src 'self' 'unsafe-inline' http://localhost:1420 ws://localhost:1420 data: blob: ipc: http://ipc.localhost https://api.github.com https://api.fontsource.org https://fonts.googleapis.com https://fonts.gstatic.com https://cdn.jsdelivr.net; script-src 'self' 'unsafe-inline' http://localhost:1420; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com https://cdn.jsdelivr.net; img-src 'self' data: blob:; media-src blob:; connect-src 'self' http://localhost:1420 ws://localhost:1420 blob: data: ipc: http://ipc.localhost https://api.github.com https://api.fontsource.org https://fonts.googleapis.com https://fonts.gstatic.com https://cdn.jsdelivr.net"`,
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), devCspPlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'esnext',
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        overlay: resolve(import.meta.dirname, 'overlay.html'),
      },
    },
  },
});
