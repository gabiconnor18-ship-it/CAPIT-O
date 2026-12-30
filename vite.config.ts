import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig, type Plugin} from 'vite';

// A imagem de prévia (Open Graph) fica versionada em base64 texto e é
// emitida como og-image.jpg no build, para o link da loja ter prévia
// no WhatsApp/redes sociais.
function ogImagePlugin(): Plugin {
  return {
    name: 'og-image',
    generateBundle() {
      const b64 = fs.readFileSync(path.resolve(__dirname, 'src/og-image.b64.txt'), 'utf8');
      this.emitFile({
        type: 'asset',
        fileName: 'og-image.jpg',
        source: Buffer.from(b64.replace(/\s/g, ''), 'base64'),
      });
    },
  };
}

// Ícones do PWA (loja instalável) versionados em base64 texto, emitidos no build.
function pwaIconsPlugin(): Plugin {
  const files: Array<[string, string]> = [
    ['src/pwa-icons/icon-192.b64.txt', 'icons/icon-192.png'],
    ['src/pwa-icons/icon-512.b64.txt', 'icons/icon-512.png'],
    ['src/pwa-icons/icon-maskable-512.b64.txt', 'icons/icon-maskable-512.png'],
    ['src/pwa-icons/apple-touch-icon-180.b64.txt', 'icons/apple-touch-icon-180.png'],
    ['src/pwa-icons/admin-icon-192.b64.txt', 'icons/admin-icon-192.png'],
    ['src/pwa-icons/admin-icon-512.b64.txt', 'icons/admin-icon-512.png'],
    ['src/pwa-icons/admin-icon-maskable-512.b64.txt', 'icons/admin-icon-maskable-512.png'],
    ['src/pwa-icons/admin-apple-touch-icon-180.b64.txt', 'icons/admin-apple-touch-icon-180.png'],
  ];
  return {
    name: 'pwa-icons',
    generateBundle() {
      for (const [src, fileName] of files) {
        const b64 = fs.readFileSync(path.resolve(__dirname, src), 'utf8');
        this.emitFile({type: 'asset', fileName, source: Buffer.from(b64.replace(/\s/g, ''), 'base64')});
      }
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), ogImagePlugin(), pwaIconsPlugin()],
    build: {
      rollupOptions: {
        input: {
          main: path.resolve(__dirname, 'index.html'),
          admin: path.resolve(__dirname, 'admin.html'),
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
