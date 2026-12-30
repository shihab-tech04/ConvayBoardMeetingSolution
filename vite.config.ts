import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function stripInternalPromptArtifactsPlugin(): Plugin {
  return {
    name: 'convay-strip-internal-prompt-artifacts',
    apply: 'build',
    closeBundle() {
      const aistudioDir = path.resolve(process.cwd(), 'dist', 'assets', 'aistudio');
      if (fs.existsSync(aistudioDir)) {
        fs.rmSync(aistudioDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), stripInternalPromptArtifactsPlugin()],
  optimizeDeps: {
    exclude: ['pdfjs-dist'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
  },
});
