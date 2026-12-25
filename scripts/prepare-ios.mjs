#!/usr/bin/env node
/**
 * Проверка собранных Vite веб-ассетов (www/) и пост-валидация подключения M73BlePlugin в iOS-проекте Capacitor 8.
 * Патчинг Info.plist и версий выполняется через @trapezedev/configure (scripts/trapeze.yaml).
 * Режимы:
 *   node scripts/prepare-ios.mjs [--out-dir <dir>]
 *   node scripts/prepare-ios.mjs --post-sync [--ios-dir <dir>]
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {
    postSync: false,
    outDir: path.join(ROOT_DIR, 'www'),
    iosDir: path.join(ROOT_DIR, 'ios'),
  };

  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--post-sync') {
      args.postSync = true;
    } else if (token === '--out-dir' && i + 1 < argv.length) {
      args.outDir = path.resolve(argv[++i]);
    } else if (token === '--ios-dir' && i + 1 < argv.length) {
      args.iosDir = path.resolve(argv[++i]);
    } else {
      throw new Error(`Неизвестный аргумент: ${token}`);
    }
  }
  return args;
}

function verifyWebAssets(outDir) {
  const indexPath = path.join(outDir, 'index.html');
  if (!fs.existsSync(indexPath)) {
    throw new Error(`Отсутствует собранный ${indexPath}. Сначала выполните npm run build:native`);
  }

  if (fs.existsSync(path.join(outDir, 'sw.js'))) {
    throw new Error('sw.js не должен попадать в www/ нативного приложения (используйте npm run build:native)');
  }

  const rootEntries = fs.readdirSync(outDir);
  if (rootEntries.some((name) => /^workbox-.*\.js$/i.test(name))) {
    throw new Error('Файлы workbox-*.js не должны попадать в www/ нативного приложения (используйте npm run build:native)');
  }

  const assetsDir = path.join(outDir, 'assets');
  const hasJsBundle = fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).some((name) => name.endsWith('.js'));
  if (!hasJsBundle) {
    throw new Error(`В ${assetsDir} не найден собранный JS-бандл Vite. Сначала выполните npm run build:native`);
  }

  console.log(`[prepare-ios] Проверены собранные веб-ассеты Vite в ${outDir} (без sw.js)`);
  return true;
}

function postSyncIos({ iosDir }) {
  const appDir = path.join(iosDir, 'App', 'App');
  const plistPath = path.join(appDir, 'Info.plist');
  const capConfigPath = path.join(appDir, 'capacitor.config.json');
  const capSpmPath = path.join(iosDir, 'App', 'CapApp-SPM', 'Package.swift');

  if (!fs.existsSync(capConfigPath)) {
    throw new Error(`Не найден ${capConfigPath}`);
  }

  const capConfig = JSON.parse(fs.readFileSync(capConfigPath, 'utf8'));
  const classList = Array.isArray(capConfig.packageClassList) ? capConfig.packageClassList : [];
  if (!classList.includes('M73BlePlugin')) {
    throw new Error(
      `В ${capConfigPath} отсутствует M73BlePlugin в packageClassList (найдено: ${JSON.stringify(classList)})`,
    );
  }

  const podfilePath = path.join(iosDir, 'App', 'Podfile');
  if (fs.existsSync(capSpmPath)) {
    const spmText = fs.readFileSync(capSpmPath, 'utf8');
    if (!spmText.includes('M73BlePlugin')) {
      throw new Error(`В ${capSpmPath} не подключён локальный пакет M73BlePlugin`);
    }
  } else if (fs.existsSync(podfilePath)) {
    const podText = fs.readFileSync(podfilePath, 'utf8');
    if (!podText.includes('M73BlePlugin') && !podText.includes('m73-ble-plugin')) {
      throw new Error(`В ${podfilePath} не подключён локальный pod M73BlePlugin`);
    }
  } else {
    throw new Error(`Не найден ни ${capSpmPath}, ни ${podfilePath} — невозможно проверить подключение плагина M73BlePlugin`);
  }

  if (!fs.existsSync(plistPath)) {
    throw new Error(`Не найден ${plistPath}`);
  }

  if (process.platform === 'darwin') {
    execFileSync('plutil', ['-lint', plistPath], { stdio: 'inherit' });
  }

  console.log(`[prepare-ios] Подключение плагина M73BlePlugin и Info.plist проверены (${iosDir})`);
}

const isCli = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  try {
    const args = parseArgs(process.argv);
    if (args.postSync) {
      postSyncIos(args);
    } else {
      verifyWebAssets(args.outDir);
    }
  } catch (err) {
    console.error(`[prepare-ios] Ошибка: ${err.message}`);
    process.exit(1);
  }
}

export { verifyWebAssets, postSyncIos };
