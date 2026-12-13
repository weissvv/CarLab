# Priora Diag M73

Диагностический сканер и скоростной логгер для ЭБУ **Итэлма М73** (ВАЗ 2170 Приора, Калина, 2114 — KWP2000 Fast Init) через **ELM327 BLE**. Работает оффлайн как веб-приложение (PWA) и как нативное приложение для **Android** и **iOS**.

[![Latest Release](https://img.shields.io/github/v/release/weissvv/OBD-Scanner-M73?label=Release)](https://github.com/weissvv/OBD-Scanner-M73/releases/latest)
[![Android APK](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/android-release.yml/badge.svg)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/android-release.yml)
[![iOS IPA](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/ios-release.yml/badge.svg)](https://github.com/weissvv/OBD-Scanner-M73/actions/workflows/ios-release.yml)

---

## Скачать и запустить

| Способ | Установка / запуск |
| :--- | :--- |
| **Android (.apk)** | Скачайте `PrioraDiagM73-v*.apk` в [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) |
| **iOS (.ipa / SideStore)** | [**GitHub Releases**](https://github.com/weissvv/OBD-Scanner-M73/releases/latest) или добавьте источник SideStore: `https://weissvv.github.io/OBD-Scanner-M73/source.json` |
| **Веб / PWA (Chrome / Bluefy)** | Откройте [**weissvv.github.io/OBD-Scanner-M73**](https://weissvv.github.io/OBD-Scanner-M73/) |

---

## Возможности

- **Телеметрия `21 01` в реальном времени:** обороты, ДМРВ, УОЗ, отскок по детонации, впрыск, ДК1/ДК2, РХХ, пропуски по цилиндрам (1-3-4-2), 16 флагов ЭБУ.
- **АЦП датчиков `21 03`:** контроль напряжений ДМРВ покоя, ДПДЗ, ДК1/ДК2, ДТОЖ, ДД и бортсети с оценкой состояния.
- **Виджеты и осциллограф:** настраиваемая панель (Drag & Drop) и 12-канальный осциллограф на Canvas.
- **Исполнительные механизмы (`0x30`) и DTC:** управление РХХ, УОЗ, СО, тесты вентиляторов/бензонасоса/форсунок/катушек, чтение/сброс ошибок и инициализация ЭБУ (`11 01`).
- **Фоновая запись и CSV-экспорт:** запись до 45 000 точек в IndexedDB, фоновый BLE-опрос (Foreground Service на Android, CoreBluetooth на iOS), экспорт 66 колонок в **CSV** (OpenDiag / ReadLogs / Excel) и Flight Recorder терминала (`.txt`).

## Совместимость

- **ЭБУ:** Итэлма М73 (`ST10F273`, ВАЗ-21126 16V / ВАЗ-21114 8V, KWP2000 Fast Init `AT SP 5`, `AT IIA 10`).
- **Адаптер:** ELM327 **v1.5 BLE** (PIC18F25K80; профили `FFF0`, `FFE0`, Nordic UART, `18F0`).

## Структура проекта

```text
├── index.html, sw.js, manifest.json, source.json   # Точка входа PWA и источник SideStore
├── src/                                            # Основной код (app, m73, elm327, native-ble, logger, widgets, styles)
├── native/m73-ble-plugin/                          # Нативный Capacitor BLE-плагин (Swift для iOS, Kotlin для Android)
├── scripts/                                        # Скрипты подготовки iOS / Android и обновления source.json
├── tests/                                          # Автономные регрессионные тесты (npm test)
├── docs/                                           # Подробная техническая документация
└── .github/workflows/                              # Автосборка Android .apk и iOS .ipa
```

## Техническая документация

- [Протокол KWP2000, K-Line и защитные механизмы](docs/protocol-and-kline.md)
- [Побайтовая карта телеметрии `21 01`, АЦП `21 03` и структура CSV](docs/telemetry-reference.md)
- [Архитектура PWA, оффлайн-кэша и нативных приложений iOS / Android](docs/pwa-and-ios-architecture.md)

---

**Лицензия:** [MIT](LICENSE). Управление ИМ, сброс ошибок и инициализация ЭБУ выполняются на ответственность владельца автомобиля (только на стоящем автомобиле).
