import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const manifestJson = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'manifest.json'), 'utf8')
);

const VIRTUAL_PWA_REGISTER_ID = 'virtual:pwa-register';
const RESOLVED_VIRTUAL_PWA_STUB_ID = '\0' + VIRTUAL_PWA_REGISTER_ID;

/**
 * Заглушка virtual:pwa-register для нативных сборок Capacitor (CAPACITOR_BUILD=1),
 * когда VitePWA полностью отключён и sw.js не генерируется.
 */
function capacitorPwaStubPlugin() {
  return {
    name: 'carlab-capacitor-pwa-stub',
    resolveId(id) {
      if (id === VIRTUAL_PWA_REGISTER_ID) {
        return RESOLVED_VIRTUAL_PWA_STUB_ID;
      }
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_PWA_STUB_ID) {
        return 'export function registerSW() { return async () => {}; }\n';
      }
      return null;
    }
  };
}

/**
 * Копирует статические файлы из корня репозитория (иконки, privacy.html и source.json для PWA/SideStore)
 * в выходную директорию www/ без включения ручного sw.js.
 */
function copyRootStaticAssetsPlugin(isCapacitorBuild) {
  const filesToEmit = isCapacitorBuild
    ? ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']
    : ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'privacy.html', 'source.json'];

  return {
    name: 'carlab-copy-root-static-assets',
    generateBundle() {
      for (const fileName of filesToEmit) {
        const absPath = path.resolve(__dirname, fileName);
        if (!fs.existsSync(absPath)) continue;
        this.emitFile({
          type: 'asset',
          fileName,
          source: fs.readFileSync(absPath)
        });
      }
    }
  };
}

export default defineConfig(({ mode }) => {
  const isCapacitorBuild = process.env.CAPACITOR_BUILD === '1' || mode === 'native';

  const plugins = [
    preact(),
    copyRootStaticAssetsPlugin(isCapacitorBuild)
  ];

  if (isCapacitorBuild) {
    plugins.push(capacitorPwaStubPlugin());
  } else {
    plugins.push(
      VitePWA({
        registerType: 'prompt',
        injectRegister: false,
        manifestFilename: 'manifest.json',
        manifest: manifestJson,
        includeManifestIcons: false,
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg}'],
          globIgnores: ['**/privacy.html'],
          navigateFallback: 'index.html',
          navigateFallbackDenylist: [
            /(?:^|\/)privacy\.html(?:$|\?)/i,
            /(?:^|\/)source\.json(?:$|\?)/i
          ],
          cleanupOutdatedCaches: true
        }
      })
    );
  }

  return {
    base: './',
    publicDir: false,
    define: {
      __CAPACITOR_BUILD__: JSON.stringify(isCapacitorBuild)
    },
    build: {
      outDir: 'www',
      emptyOutDir: true
    },
    plugins
  };
});
