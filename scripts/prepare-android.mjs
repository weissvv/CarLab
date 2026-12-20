#!/usr/bin/env node
/**
 * Проверка собранных Vite веб-ассетов (www/) и пост-валидация подключения M73BlePlugin в Android-проекте Capacitor 8.
 * Патчинг Gradle, манифеста и ресурсов выполняется через @trapezedev/configure (scripts/trapeze.yaml).
 * Режимы:
 *   node scripts/prepare-android.mjs [--out-dir <dir>]
 *   node scripts/prepare-android.mjs --post-sync [--android-dir <dir>]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifyWebAssets } from './prepare-ios.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    postSync: false,
    outDir: path.join(ROOT_DIR, 'www'),
    androidDir: path.join(ROOT_DIR, 'android'),
  };

  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--post-sync') {
      args.postSync = true;
    } else if (token === '--out-dir' && i + 1 < argv.length) {
      args.outDir = path.resolve(argv[++i]);
    } else if (token === '--android-dir' && i + 1 < argv.length) {
      args.androidDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Неизвестный аргумент: ${token}`);
    }
  }
  return args;
}

function postSyncAndroid({ androidDir }) {
  const pluginsJsonPath = path.join(androidDir, 'app', 'src', 'main', 'assets', 'capacitor.plugins.json');
  const capSettingsPath = path.join(androidDir, 'capacitor.settings.gradle');

  if (!fs.existsSync(pluginsJsonPath)) {
    throw new Error(`Не найден ${pluginsJsonPath}`);
  }
  const pluginsJson = JSON.parse(fs.readFileSync(pluginsJsonPath, 'utf8'));
  const hasM73Plugin =
    Array.isArray(pluginsJson) &&
    pluginsJson.some((entry) => entry && typeof entry.classpath === 'string' && entry.classpath.includes('M73BlePlugin'));
  if (!hasM73Plugin) {
    throw new Error(`В ${pluginsJsonPath} отсутствует M73BlePlugin (найдено: ${JSON.stringify(pluginsJson)})`);
  }

  if (!fs.existsSync(capSettingsPath)) {
    throw new Error(`Не найден ${capSettingsPath}`);
  }
  const capSettings = fs.readFileSync(capSettingsPath, 'utf8');
  if (!capSettings.includes('m73-ble-plugin')) {
    throw new Error(`В ${capSettingsPath} не подключён локальный модуль m73-ble-plugin`);
  }

  // @capacitor/assets оборачивает <background> в <inset android:inset="16.7%" />, из-за чего
  // при параллаксе на Android-лаунчерах за пределами 72dp может появляться чёрная кайма.
  // Делаем <background> полноразмерным (108dp), оставляя <foreground> в безопасной области 72dp.
  const anydpiDir = path.join(androidDir, 'app', 'src', 'main', 'res', 'mipmap-anydpi-v26');
  for (const xmlName of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
    const xmlPath = path.join(anydpiDir, xmlName);
    if (!fs.existsSync(xmlPath)) continue;
    const xml = fs.readFileSync(xmlPath, 'utf8');
    const patched = xml.replace(
      /<background>\s*<inset\s+android:drawable="@mipmap\/ic_launcher_background"\s+android:inset="[^"]+"\s*\/>\s*<\/background>/,
      '<background android:drawable="@mipmap/ic_launcher_background" />'
    );
    if (patched !== xml) {
      fs.writeFileSync(xmlPath, patched, 'utf8');
    }
  }

  console.log(`[prepare-android] Подключение плагина M73BlePlugin проверено (${androidDir})`);
}

const isCli = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  try {
    const args = parseArgs(process.argv);
    if (args.postSync) {
      postSyncAndroid(args);
    } else {
      verifyWebAssets(args.outDir);
    }
  } catch (err) {
    console.error(`[prepare-android] Ошибка: ${err.message}`);
    process.exit(1);
  }
}

export { verifyWebAssets, postSyncAndroid };
