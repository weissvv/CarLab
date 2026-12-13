<div align="center">

<a href="https://github.com/weissvv/OBD-Scanner-M73/releases/latest">
  <img src="docs/screenshots/banner.jpg" alt="Priora Diag M73 — Android, iOS, PWA" width="100%">
</a>

<br>

[![Latest Release](https://img.shields.io/github/v/release/weissvv/OBD-Scanner-M73?style=for-the-badge&color=0A84FF&label=Release)](https://github.com/weissvv/OBD-Scanner-M73/releases/latest)
[![Android APK](https://img.shields.io/github/actions/workflow/status/weissvv/OBD-Scanner-M73/android-release.yml?style=for-the-badge&logo=android&logoColor=white&label=Android%20APK)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/android-release.yml)
[![iOS IPA](https://img.shields.io/github/actions/workflow/status/weissvv/OBD-Scanner-M73/ios-release.yml?style=for-the-badge&logo=apple&logoColor=white&label=iOS%20IPA)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/ios-release.yml)
[![Web PWA](https://img.shields.io/badge/Web%20PWA-Открыть-1C1C1E?style=for-the-badge&logo=googlechrome&logoColor=white)](https://weissvv.github.io/OBD-Scanner-M73/)

<p>
  Диагностический сканер и скоростной логгер для ЭБУ <strong>Итэлма М73</strong> (ВАЗ Приора / Калина / 2114 — KWP2000 Fast Init) через <strong>ELM327 BLE</strong>.<br>
  Работает полностью оффлайн на <strong>Android</strong>, <strong>iOS</strong> и в браузере (<strong>PWA</strong>).
</p>

</div>

---

## Скачать и запустить

| Платформа | Как установить / открыть |
| :--- | :--- |
| **Android (`.apk`)** | Скачайте `PrioraDiagM73-v*.apk` из [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) |
| **iOS (`.ipa` / SideStore)** | [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) или источник SideStore: `https://weissvv.github.io/OBD-Scanner-M73/source.json` |
| **Веб / PWA (Chrome / Bluefy)** | Откройте [**weissvv.github.io/OBD-Scanner-M73**](https://weissvv.github.io/OBD-Scanner-M73/) |

## Интерфейс

<div align="center">
  <table>
    <tr>
      <td align="center"><img src="docs/screenshots/dashboard.jpg" alt="Панель датчиков" width="190"></td>
      <td align="center"><img src="docs/screenshots/logger.jpg" alt="Флаги и логгер CSV" width="190"></td>
      <td align="center"><img src="docs/screenshots/adc.jpg" alt="Каналы АЦП" width="190"></td>
      <td align="center"><img src="docs/screenshots/controls.jpg" alt="Управление уставками" width="190"></td>
    </tr>
    <tr>
      <td align="center"><sub>Панель датчиков</sub></td>
      <td align="center"><sub>Флаги и логгер CSV</sub></td>
      <td align="center"><sub>Каналы АЦП</sub></td>
      <td align="center"><sub>Управление уставками</sub></td>
    </tr>
  </table>
</div>

<details>
  <summary>Ещё скриншоты: тесты реле, форсунки и сброс ЭБУ, справочник АЦП, DTC, терминал</summary>
  <br>
  <div align="center">
    <table>
      <tr>
        <td align="center"><img src="docs/screenshots/relays.jpg" alt="Реле и индикация" width="190"></td>
        <td align="center"><img src="docs/screenshots/injectors.jpg" alt="Форсунки, катушки и сброс ЭБУ" width="190"></td>
        <td align="center"><img src="docs/screenshots/adc-ref.jpg" alt="Справочник допусков АЦП" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Реле и индикация</sub></td>
        <td align="center"><sub>Форсунки и сброс ЭБУ</sub></td>
        <td align="center"><sub>Справочник допусков АЦП</sub></td>
      </tr>
    </table>
    <table>
      <tr>
        <td align="center"><img src="docs/screenshots/dtc.jpg" alt="Память ошибок DTC" width="190"></td>
        <td align="center"><img src="docs/screenshots/terminal.jpg" alt="Прямой терминал ELM327" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Память ошибок (DTC)</sub></td>
        <td align="center"><sub>Терминал ELM327</sub></td>
      </tr>
    </table>
  </div>
</details>

## Основные возможности

- **Телеметрия `21 01`:** обороты, ДМРВ, УОЗ, отскок по детонации, впрыск, ДК1/ДК2, РХХ, пропуски по цилиндрам (`1-3-4-2`) и 16 флагов ЭБУ.
- **АЦП `21 03`:** напряжения ДМРВ покоя, ДПДЗ, ДК1/ДК2, ДТОЖ, ДД и бортсети с оценкой состояния и режимом Евро-2.
- **Виджеты и осциллограф:** настраиваемая сетка (Drag & Drop) и 12-канальный осциллограф на Canvas.
- **Исполнительные механизмы (`0x30`) и DTC:** уставки ХХ/РХХ/УОЗ/КПА, тесты вентиляторов, форсунок, катушек, чтение/сброс ошибок и инициализация ЭБУ (`11 01`).
- **Фоновая запись и CSV:** до 45 000 точек в IndexedDB, нативный фоновый BLE-опрос (Foreground Service на Android, CoreBluetooth на iOS), экспорт 66 колонок в **CSV** (OpenDiag / ReadLogs / Excel) и Flight Recorder терминала (`.txt`).

## Совместимость

- **ЭБУ:** Итэлма М73 (`ST10F273`, ВАЗ-21126 16V / ВАЗ-21114 8V, KWP2000 Fast Init `AT SP 5`, `AT IIA 10`).
- **Адаптер:** ELM327 **v1.5 BLE** (`PIC18F25K80`; профили `FFF0`, `FFE0`, Nordic UART, `18F0`).

## Структура проекта

| Путь | Назначение |
| :--- | :--- |
| `index.html`, `sw.js`, `manifest.json`, `source.json` | Точка входа PWA, оффлайн-кэш и источник SideStore |
| `src/` | Веб-приложение: протокол М73, ELM327 BLE, логгер, виджеты, UI |
| `native/m73-ble-plugin/` | Нативный Capacitor BLE-плагин (Swift для iOS, Kotlin для Android) |
| `scripts/` | Подготовка сборок iOS / Android и обновление `source.json` |
| `tests/` | Автономные регрессионные тесты (`npm test`) |
| `docs/` | Подробная техническая документация и скриншоты |
| `.github/workflows/` | Автосборка Android `.apk` и iOS `.ipa` |

## Техническая документация

- [Протокол KWP2000, K-Line и защитные механизмы](docs/protocol-and-kline.md)
- [Побайтовая карта телеметрии `21 01`, АЦП `21 03` и структура CSV](docs/telemetry-reference.md)
- [Архитектура PWA, оффлайн-кэша и нативных приложений iOS / Android](docs/pwa-and-ios-architecture.md)

---

<sub>**Лицензия:** [MIT](LICENSE). Управление ИМ, сброс ошибок и инициализация ЭБУ выполняются на ответственность владельца (только на стоящем автомобиле).</sub>
