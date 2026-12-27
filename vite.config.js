import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.resolve(__dirname, 'public');

const manifestJson = JSON.parse(
  fs.readFileSync(path.join(PUBLIC_DIR, 'manifest.json'), 'utf8')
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
 * Копирует статические файлы из public/ (иконки, privacy.html и source.json для PWA/SideStore)
 * в выходную директорию www/ без включения ручного sw.js.
 */
function copyPublicStaticAssetsPlugin(isCapacitorBuild) {
  const filesToEmit = isCapacitorBuild
    ? ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png']
    : ['icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'privacy.html', 'source.json'];

  return {
    name: 'carlab-copy-public-static-assets',
    generateBundle() {
      for (const fileName of filesToEmit) {
        const absPath = path.join(PUBLIC_DIR, fileName);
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

export default defineConfig(({ command, mode }) => {
  const isCapacitorBuild = process.env.CAPACITOR_BUILD === '1' || mode === 'native';

  const plugins = [
    preact(),
    copyPublicStaticAssetsPlugin(isCapacitorBuild)
  ];

  if (isCapacitorBuild) {
    plugins.push(capacitorPwaStubPlugin());
  } else if (mode !== 'test') {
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
          maximumFileSizeToCacheInBytes: 2 * 1024 * 1024,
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
    publicDir: command === 'serve' ? 'public' : false,
    define: {
      __CAPACITOR_BUILD__: JSON.stringify(isCapacitorBuild)
    },
    build: {
      outDir: 'www',
      emptyOutDir: true,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-preact',
                test: /[\\/]node_modules[\\/](?:preact|@preact)[\\/]/
              },
              {
                name: 'dtc-vaz',
                test: /[\\/]src[\\/]core[\\/]dtc-catalog[\\/](?:vaz-|obd2-base|ftb-)/
              },
              {
                name: 'protocols-vaz-body',
                test: /[\\/]src[\\/]core[\\/]protocols[\\/](?:vaz-body|vaz-bcm|vaz-transmission)/
              },
              {
                name: 'protocols-vaz-engine',
                test: /[\\/]src[\\/]core[\\/]protocols[\\/](?:vaz-can|vaz-ems31xx|vaz-legacy|mikas|vaz-firmware|vaz-recorder|m73|vaz\.ts)/
              },
              {
                name: 'protocols-obd2',
                test: /[\\/]src[\\/]core[\\/]protocols[\\/](?:obd2|vag-tp20)/
              },
              {
                name: 'ui-secondary',
                test: /[\\/]src[\\/]features[\\/](?:dtc|actuators|terminal|profiles|passport|speed-test)[\\/]/
              }
            ]
          }
        }
      }
    },
    plugins
  };
});
