#!/usr/bin/env node
/**
 * Подготовка веб-ассетов (www/) и пост-обработка сгенерированного Android-проекта Capacitor 7.
 * Режимы:
 *   node scripts/prepare-android.mjs [--out-dir <dir>]
 *   node scripts/prepare-android.mjs --post-sync [--android-dir <dir>] [--version <ver>] [--build <num>]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { WEB_RUNTIME_FILES, prepareWebAssets } from './prepare-ios.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const KOTLIN_VERSION = '1.9.25';

function parseArgs(argv) {
  const args = {
    postSync: false,
    outDir: path.join(ROOT_DIR, 'www'),
    androidDir: path.join(ROOT_DIR, 'android'),
    version: '',
    build: ''
  };

  for (let i = 2; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--post-sync') {
      args.postSync = true;
    } else if (token === '--out-dir' && i + 1 < argv.length) {
      args.outDir = path.resolve(argv[++i]);
    } else if (token === '--android-dir' && i + 1 < argv.length) {
      args.androidDir = path.resolve(argv[++i]);
    } else if (token === '--version' && i + 1 < argv.length) {
      args.version = String(argv[++i]).replace(/^v/i, '').trim();
    } else if (token === '--build' && i + 1 < argv.length) {
      args.build = String(argv[++i]).trim();
    } else {
      throw new Error(`Неизвестный аргумент: ${token}`);
    }
  }
  return args;
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function patchRootBuildGradle(gradleText) {
  let next = gradleText;
  if (!next.includes('kotlin_version')) {
    next = next.replace(
      /(buildscript\s*\{)/,
      `$1\n    ext.kotlin_version = '${KOTLIN_VERSION}'`
    );
  }
  if (!next.includes('kotlin-gradle-plugin')) {
    next = next.replace(
      /(classpath\s+['"]com\.android\.tools\.build:gradle:[^'"]+['"])/,
      `$1\n        classpath "org.jetbrains.kotlin:kotlin-gradle-plugin:$kotlin_version"`
    );
  }
  return next;
}

function patchAppBuildGradle(gradleText, { version, build }) {
  let next = gradleText;
  if (build) {
    const parsedBuild = parseInt(build, 10);
    if (!Number.isFinite(parsedBuild) || parsedBuild < 1) {
      throw new Error(`Некорректный номер сборки versionCode: '${build}'`);
    }
    next = next.replace(/(\bversionCode\s+)\d+/, `$1${parsedBuild}`);
  }
  if (version) {
    const safeVer = String(version).replace(/["\\]/g, '');
    next = next.replace(/(\bversionName\s+)"[^"]*"/, `$1"${safeVer}"`);
  }
  return next;
}

function patchStringsXml(xmlText) {
  let next = xmlText;
  const appName = escapeXml('CarLab');
  next = next.replace(
    /(<string\s+name="app_name">)[\s\S]*?(<\/string>)/,
    `$1${appName}$2`
  );
  next = next.replace(
    /(<string\s+name="title_activity_main">)[\s\S]*?(<\/string>)/,
    `$1${appName}$2`
  );
  return next;
}

function patchStylesXml(xmlText) {
  if (xmlText.includes('android:statusBarColor')) {
    return xmlText;
  }
  return xmlText.replace(
    /(<style\s+name="AppTheme\.NoActionBar"[^>]*>)/,
    `$1\n        <item name="android:statusBarColor">#000000</item>\n        <item name="android:navigationBarColor">#000000</item>\n        <item name="android:windowBackground">#000000</item>`
  );
}

function patchAndroidManifestXml(xmlText) {
  let next = xmlText;
  if (next.includes('android:allowBackup="true"')) {
    next = next.replace('android:allowBackup="true"', 'android:allowBackup="false"');
  }
  next = next.replace(
    /(android:configChanges=")([^"]+)(")/,
    (match, prefix, value, suffix) => {
      const parts = value.split('|').filter(Boolean);
      for (const extra of ['density', 'fontScale', 'layoutDirection']) {
        if (!parts.includes(extra)) parts.push(extra);
      }
      return `${prefix}${parts.join('|')}${suffix}`;
    }
  );
  return next;
}

function updateLauncherIcons(androidDir) {
  const icon512 = path.join(ROOT_DIR, 'icon-512.png');
  const icon192 = path.join(ROOT_DIR, 'icon-192.png');
  if (!fs.existsSync(icon512) && !fs.existsSync(icon192)) return;

  const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
  if (!fs.existsSync(resDir)) return;

  // Удаляем адаптивные XML-обёртки из шаблона, чтобы Android использовал фирменный растровый логотип CarLab
  const anydpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  if (fs.existsSync(anydpiDir)) {
    fs.rmSync(anydpiDir, { recursive: true, force: true });
  }

  const densityMap = [
    ['mipmap-mdpi', icon192],
    ['mipmap-hdpi', icon192],
    ['mipmap-xhdpi', icon192],
    ['mipmap-xxhdpi', icon512],
    ['mipmap-xxxhdpi', icon512]
  ];

  let updated = 0;
  for (const [folder, preferredSrc] of densityMap) {
    const src = fs.existsSync(preferredSrc) ? preferredSrc : icon512;
    const dir = path.join(resDir, folder);
    if (!fs.existsSync(dir)) continue;
    for (const fileName of ['ic_launcher.png', 'ic_launcher_round.png']) {
      const dst = path.join(dir, fileName);
      if (fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        updated += 1;
      }
    }
    // Без mipmap-anydpi-v26 файл ic_launcher_foreground.png не используется — удаляем, чтобы не раздувать APK
    const fgDst = path.join(dir, 'ic_launcher_foreground.png');
    if (fs.existsSync(fgDst)) {
      fs.rmSync(fgDst, { force: true });
    }
  }
  if (updated > 0) {
    console.log(`[prepare-android] Обновлено иконок лаунчера: ${updated}`);
  }
}

function postSyncAndroid({ androidDir, version, build }) {
  const pluginsJsonPath = path.join(androidDir, 'app', 'src', 'main', 'assets', 'capacitor.plugins.json');
  const capSettingsPath = path.join(androidDir, 'capacitor.settings.gradle');
  const rootBuildGradlePath = path.join(androidDir, 'build.gradle');
  const appBuildGradlePath = path.join(androidDir, 'app', 'build.gradle');
  const appManifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
  const stringsXmlPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'strings.xml');
  const stylesXmlPath = path.join(androidDir, 'app', 'src', 'main', 'res', 'values', 'styles.xml');

  if (!fs.existsSync(pluginsJsonPath)) {
    throw new Error(`Не найден ${pluginsJsonPath}`);
  }
  const pluginsJson = JSON.parse(fs.readFileSync(pluginsJsonPath, 'utf8'));
  const hasM73Plugin = Array.isArray(pluginsJson) && pluginsJson.some(
    (entry) => entry && typeof entry.classpath === 'string' && entry.classpath.includes('M73BlePlugin')
  );
  if (!hasM73Plugin) {
    throw new Error(
      `В ${pluginsJsonPath} отсутствует M73BlePlugin (найдено: ${JSON.stringify(pluginsJson)})`
    );
  }

  if (!fs.existsSync(capSettingsPath)) {
    throw new Error(`Не найден ${capSettingsPath}`);
  }
  const capSettings = fs.readFileSync(capSettingsPath, 'utf8');
  if (!capSettings.includes('m73-ble-plugin')) {
    throw new Error(`В ${capSettingsPath} не подключён локальный модуль m73-ble-plugin`);
  }

  if (fs.existsSync(rootBuildGradlePath)) {
    const rawRoot = fs.readFileSync(rootBuildGradlePath, 'utf8');
    const patchedRoot = patchRootBuildGradle(rawRoot);
    fs.writeFileSync(rootBuildGradlePath, patchedRoot, 'utf8');
  }

  if (!fs.existsSync(appBuildGradlePath)) {
    throw new Error(`Не найден ${appBuildGradlePath}`);
  }
  const rawAppGradle = fs.readFileSync(appBuildGradlePath, 'utf8');
  const patchedAppGradle = patchAppBuildGradle(rawAppGradle, { version, build });
  fs.writeFileSync(appBuildGradlePath, patchedAppGradle, 'utf8');

  if (fs.existsSync(appManifestPath)) {
    const rawManifest = fs.readFileSync(appManifestPath, 'utf8');
    fs.writeFileSync(appManifestPath, patchAndroidManifestXml(rawManifest), 'utf8');
  }

  if (fs.existsSync(stringsXmlPath)) {
    const rawStrings = fs.readFileSync(stringsXmlPath, 'utf8');
    fs.writeFileSync(stringsXmlPath, patchStringsXml(rawStrings), 'utf8');
  }

  if (fs.existsSync(stylesXmlPath)) {
    const rawStyles = fs.readFileSync(stylesXmlPath, 'utf8');
    fs.writeFileSync(stylesXmlPath, patchStylesXml(rawStyles), 'utf8');
  }

  updateLauncherIcons(androidDir);

  console.log(`[prepare-android] Gradle, ресурсы и плагин M73BlePlugin проверены (${androidDir})`);
}

const isCli = Boolean(process.argv[1]) && path.resolve(process.argv[1]) === __filename;
if (isCli) {
  try {
    const args = parseArgs(process.argv);
    if (args.postSync) {
      postSyncAndroid(args);
    } else {
      prepareWebAssets(args.outDir);
    }
  } catch (err) {
    console.error(`[prepare-android] Ошибка: ${err.message}`);
    process.exit(1);
  }
}

export {
  WEB_RUNTIME_FILES,
  KOTLIN_VERSION,
  patchRootBuildGradle,
  patchAppBuildGradle,
  patchAndroidManifestXml,
  patchStringsXml,
  patchStylesXml,
  prepareWebAssets,
  postSyncAndroid
};
