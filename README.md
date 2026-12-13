<div align="center">

<a href="https://github.com/weissvv/OBD-Scanner-M73/releases/latest">
  <img src="docs/screenshots/banner.jpg" alt="Priora Diag M73 — Android, iOS, PWA" width="100%">
</a>

<br>

[![Latest Release](https://img.shields.io/github/v/release/weissvv/OBD-Scanner-M73?style=for-the-badge&color=0A84FF&label=Release)](https://github.com/weissvv/OBD-Scanner-M73/releases/latest)
[![Android APK](https://img.shields.io/github/actions/workflow/status/weissvv/OBD-Scanner-M73/android-release.yml?style=for-the-badge&logo=android&logoColor=white&label=Android%20APK)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/android-release.yml)
[![iOS IPA](https://img.shields.io/github/actions/workflow/status/weissvv/OBD-Scanner-M73/ios-release.yml?style=for-the-badge&logo=apple&logoColor=white&label=iOS%20IPA)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/ios-release.yml)
[![Web PWA](https://img.shields.io/badge/Открыть%20в%20браузере-1C1C1E?style=for-the-badge&logo=googlechrome&logoColor=white)](https://weissvv.github.io/OBD-Scanner-M73/)

<p>
  Диагностический сканер и логгер поездок для ЭБУ <strong>Итэлма / Автэл М73</strong> (автомобили ВАЗ / LADA) через адаптер <strong>ELM327</strong>.<br>
  Работает полностью оффлайн на <strong>Android</strong>, <strong>iOS</strong> и прямо в браузере.
</p>

</div>

---

## Скачать и запустить

| Платформа | Как установить / открыть |
| :--- | :--- |
| **Android** | Скачайте файл `.apk` из [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) и установите на телефон |
| **iOS (SideStore)** | [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) или добавьте источник в SideStore: `https://weissvv.github.io/OBD-Scanner-M73/source.json` |
| **В браузере** | Откройте [**weissvv.github.io/OBD-Scanner-M73**](https://weissvv.github.io/OBD-Scanner-M73/) (Chrome на Android, Bluefy на iOS) |

## Интерфейс

<div align="center">
  <table>
    <tr>
      <td align="center"><img src="docs/screenshots/dashboard.jpg" alt="Панель датчиков" width="190"></td>
      <td align="center"><img src="docs/screenshots/logger.jpg" alt="Флаги и запись поездок" width="190"></td>
      <td align="center"><img src="docs/screenshots/adc.jpg" alt="Каналы АЦП" width="190"></td>
      <td align="center"><img src="docs/screenshots/controls.jpg" alt="Управление уставками" width="190"></td>
    </tr>
    <tr>
      <td align="center"><sub>Панель датчиков</sub></td>
      <td align="center"><sub>Флаги и запись поездок</sub></td>
      <td align="center"><sub>Напряжения датчиков (АЦП)</sub></td>
      <td align="center"><sub>Управление уставками</sub></td>
    </tr>
  </table>
</div>

<details>
  <summary>Ещё скриншоты: тесты реле, форсунки и сброс ЭБУ, справочник АЦП, ошибки, терминал</summary>
  <br>
  <div align="center">
    <table>
      <tr>
        <td align="center"><img src="docs/screenshots/relays.jpg" alt="Реле и индикация" width="190"></td>
        <td align="center"><img src="docs/screenshots/injectors.jpg" alt="Форсунки, катушки и сброс ЭБУ" width="190"></td>
        <td align="center"><img src="docs/screenshots/adc-ref.jpg" alt="Справочник допусков АЦП" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Тесты реле</sub></td>
        <td align="center"><sub>Форсунки и сброс ЭБУ</sub></td>
        <td align="center"><sub>Справочник допусков АЦП</sub></td>
      </tr>
    </table>
    <table>
      <tr>
        <td align="center"><img src="docs/screenshots/dtc.jpg" alt="Ошибки двигателя" width="190"></td>
        <td align="center"><img src="docs/screenshots/terminal.jpg" alt="Терминал ELM327" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Ошибки двигателя</sub></td>
        <td align="center"><sub>Терминал ELM327</sub></td>
      </tr>
    </table>
  </div>
</details>

## Возможности

- **Датчики в реальном времени:** обороты, ДМРВ, угол зажигания, отскок по детонации, впрыск, лямбда-зонды (ДК1/ДК2), положение РХХ, пропуски зажигания по цилиндрам и рабочие флаги ЭБУ.
- **Проверка датчиков (АЦП):** напряжения ДМРВ в покое, дроссельной заслонки, ДК1/ДК2, температуры охлаждающей жидкости и воздуха, бортсети — со встроенным справочником норм и режимом Евро-2.
- **Настраиваемая панель и графики:** можно менять порядок и набор карточек под себя и открывать живые графики по любому датчику.
- **Тесты и управление:** регулировка холостого хода, РХХ и клапана продувки, проверка вентиляторов, бензонасоса, форсунок и катушек, чтение и сброс ошибок двигателя, сброс адаптаций ЭБУ.
- **Запись поездок:** автозапись с сохранением в память телефона (работает и при выключенном экране) и экспорт логов в **CSV** для OpenDiag, ReadLogs и Excel.

## Совместимость

- **ЭБУ:** Итэлма / Автэл М73 (Евро-3, тросовый дроссель, 2007–2011 гг.)
- **Адаптер:** ELM327

| Семейство | Модели | Двигатели |
| :--- | :--- | :--- |
| **LADA Priora** | 2170, 2171, 2172 | 1.6 16V (21126), 1.6 8V (21114), 1.8 16V (21128) |
| **LADA Kalina I** | 1117, 1118, 1119, ранние Kalina Sport | 1.6 8V (21114), 1.4 16V (11194), 1.6 16V |
| **LADA Samara-2** | 2113, 2114, 2115, ВИС-2347 | 1.6 8V (21114) |
| **ВАЗ 2110 / Богдан** | 2110, 2111, 2112, Богдан 2110 / 2111 / 2310 | 1.6 8V (21114), 1.6 16V (21124) |
| **ВАЗ «Классика»** | 2104, 2105, 2107, ИЖ-27175, ВИС-2345 | 1.6 8V (21067) |

## Подробнее для разработчиков

<details>
  <summary>Структура репозитория и техническая документация</summary>
  <br>

  | Путь | Назначение |
  | :--- | :--- |
  | `index.html`, `sw.js`, `manifest.json`, `source.json` | Точка входа веб-версии и источник обновлений SideStore |
  | `src/` | Основной код приложения (протокол, транспорт, логгер, виджеты, интерфейс) |
  | `native/m73-ble-plugin/` | Нативные модули Bluetooth для iOS (Swift) и Android (Kotlin) |
  | `scripts/` | Скрипты подготовки сборок iOS и Android |
  | `tests/` | Автотесты (`npm test`) |
  | `.github/workflows/` | Автосборка Android `.apk` и iOS `.ipa` |

  - [Протокол KWP2000, K-Line и защитные механизмы](docs/protocol-and-kline.md)
  - [Побайтовая карта телеметрии, АЦП и структура CSV](docs/telemetry-reference.md)
  - [Архитектура оффлайн-режима и нативных приложений](docs/pwa-and-ios-architecture.md)
</details>

---

<sub>**Лицензия:** [MIT](LICENSE). Проверка исполнительных механизмов, сброс ошибок и адаптаций выполняются на ответственность владельца (только на стоящем автомобиле).</sub>
