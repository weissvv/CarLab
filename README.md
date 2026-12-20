<div align="center">

<a href="https://github.com/weissvv/CarLab/releases/latest">
  <img src="docs/screenshots/banner.jpg" alt="CarLab — Android, iOS, PWA" width="100%">
</a>

<br>

[![Latest Release](https://img.shields.io/github/v/release/weissvv/CarLab?style=for-the-badge&color=0A84FF&label=Release)](https://github.com/weissvv/CarLab/releases/latest)
[![Android & iOS](https://img.shields.io/github/actions/workflow/status/weissvv/CarLab/release.yml?style=for-the-badge&logo=githubactions&logoColor=white&label=Android%20%26%20iOS)](https://github.com/weissvv/CarLab/actions/workflows/release.yml)
[![PWA](https://img.shields.io/github/actions/workflow/status/weissvv/CarLab/pages.yml?style=for-the-badge&logo=googlechrome&logoColor=white&label=PWA)](https://github.com/weissvv/CarLab/actions/workflows/pages.yml)
[![Web](https://img.shields.io/badge/Web-Открыть-1C1C1E?style=for-the-badge&logo=googlechrome&logoColor=white)](https://weissvv.github.io/CarLab/)

<p>
  <strong>CarLab</strong> — мультипротокольный диагностический сканер и логгер поездок через адаптер <strong>ELM327</strong> (Bluetooth LE, Bluetooth Classic SPP и Wi-Fi TCP).<br>
  Работает полностью оффлайн на <strong>Android</strong>, <strong>iOS</strong> и прямо в браузере.<br>
  Поддерживает ЭБУ <strong>ВАЗ / LADA</strong> (Итэлма / Автэл М73, Bosch 7.9.7+, Январь 7.2, M74, M86), стандартный <strong>OBD-II / CAN / UDS</strong>, <strong>VAG TP 2.0</strong> и пользовательские профили <strong>OBDb / Torque</strong>.
</p>

</div>

---

## Скачать и запустить

| Платформа | Как установить / открыть |
| :--- | :--- |
| **Android** | Скачайте файл `.apk` из [**GitHub Releases**](https://github.com/weissvv/CarLab/releases/latest) и установите на телефон |
| **iOS (SideStore)** | [**GitHub Releases**](https://github.com/weissvv/CarLab/releases/latest) или добавьте источник в SideStore: `https://weissvv.github.io/CarLab/source.json` |
| **В браузере** | Откройте [**weissvv.github.io/CarLab**](https://weissvv.github.io/CarLab/) (Chrome на Android, Bluefy на iOS) |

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
  <summary>Ещё скриншоты: настройка панели, тесты, справочник АЦП, ошибки, терминал и Bluetooth</summary>
  <br>
  <div align="center">
    <table>
      <tr>
        <td align="center"><img src="docs/screenshots/edit-mode.jpg" alt="Редактирование панели" width="190"></td>
        <td align="center"><img src="docs/screenshots/widgets.jpg" alt="Галерея виджетов" width="190"></td>
        <td align="center"><img src="docs/screenshots/flags-config.jpg" alt="Настройка флагов ЭБУ" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Редактирование панели</sub></td>
        <td align="center"><sub>Галерея виджетов</sub></td>
        <td align="center"><sub>Настройка флагов ЭБУ</sub></td>
      </tr>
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
      <tr>
        <td align="center"><img src="docs/screenshots/dtc.jpg" alt="Ошибки двигателя" width="190"></td>
        <td align="center"><img src="docs/screenshots/terminal.jpg" alt="Терминал ELM327" width="190"></td>
        <td align="center"><img src="docs/screenshots/ble-scan.jpg" alt="Выбор BLE-адаптера" width="190"></td>
      </tr>
      <tr>
        <td align="center"><sub>Ошибки двигателя</sub></td>
        <td align="center"><sub>Терминал ELM327</sub></td>
        <td align="center"><sub>Выбор BLE-адаптера</sub></td>
      </tr>
    </table>
  </div>
</details>

## Возможности

- **Мультипротокольная диагностика:** расширенная диагностика ЭБУ ВАЗ/LADA (М73, Bosch 7.9.7+, Январь 7.2, M74, M86, кузовные блоки), стандартный OBD-II / ISO-TP / UDS (Multi-PID, Multi-ECU, готовность Mode 01, Mode 06, стоп-кадр Mode 02, скан CAN), VAG TP 2.0 и импорт профилей OBDb JSON / Torque CSV.
- **Датчики в реальном времени:** обороты, ДМРВ/ДАД, угол зажигания, отскок по детонации, впрыск, лямбда-зонды (ДК1/ДК2), положение РХХ, пропуски зажигания по цилиндрам, рабочие флаги ЭБУ и пользовательские PID-формулы.
- **Проверка датчиков (АЦП):** напряжения ДМРВ в покое, дроссельной заслонки, ДК1/ДК2, температуры охлаждающей жидкости и воздуха, бортсети — со встроенным справочником норм и режимом Евро-2.
- **Настраиваемая панель, осциллограф и замер динамики:** свободная перестановка карточек, живые графики по любому датчику с выбором единиц измерения и режим замера динамики (0–100, 60–100, 80–120, 402 м, 100–0).
- **Тесты и управление:** регулировка холостого хода, РХХ и клапана продувки, проверка вентиляторов, бензонасоса, форсунок и катушек, паспорт ЭБУ, чтение и сброс ошибок двигателя, сброс адаптаций ЭБУ.
- **Запись поездок:** автозапись с сохранением в память телефона (включая фоновую запись при выключенном экране) и экспорт логов в **CSV**.

## Совместимость

- **Адаптер:** ELM327 (Bluetooth LE на Android/iOS/Web, Bluetooth Classic SPP на Android, Wi-Fi TCP на Android/iOS), включая vLinker / STN-совместимые адаптеры.
- **Поддерживаемые ЭБУ:** ВАЗ / LADA (Итэлма/Автэл М73, Bosch 7.9.7+, Январь 7.2, M74, M86), стандартный OBD-II (CAN / KWP2000 / ISO 9141 / J1850), VAG TP 2.0 (KWP2000 поверх CAN) и пользовательские профили OBDb / Torque.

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
  | `index.html`, `public/` | Точка входа веб-версии, иконки PWA, `manifest.json`, `privacy.html` и источник обновлений SideStore (`source.json`) |
  | `src/` | Основной код приложения (протоколы М73 / ВАЗ / OBD-II / VAG TP 2.0, FormulaEngine, профили, SpeedTest, транспорт, логгер, виджеты, UI) |
  | `native/` | Нативные иконки (`assets/`) и модули транспорта (`m73-ble-plugin/`: BLE, BT Classic SPP, Wi-Fi TCP) для iOS (Swift) и Android (Kotlin) |
  | `scripts/` | Скрипты и конфиги сборки iOS/Android и проверки архитектуры |
  | `tests/` | Автотесты (`npm test`) |
  | `.github/workflows/` | Автосборка Android `.apk` и iOS `.ipa` |

  - [Протокол KWP2000, K-Line и защитные механизмы](docs/protocol-and-kline.md)
  - [Побайтовая карта телеметрии, АЦП и структура CSV](docs/telemetry-reference.md)
  - [Архитектура оффлайн-режима и нативных приложений](docs/pwa-and-ios-architecture.md)
</details>

---

<sub>**Лицензия:** [MIT](LICENSE). Проверка исполнительных механизмов, сброс ошибок и адаптаций выполняются на ответственность владельца (только на стоящем автомобиле).</sub>
