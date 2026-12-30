/**
 * Модальное окно справочника эталонов и заводских допусков АЦП с адаптацией под активный `adcProfile`.
 * Рендерится в document.body через портал с сохранением дизайна Liquid Glass.
 */

import { createPortal } from 'preact/compat';
import type { AdcProfileKind } from '../../core/adc-evaluator';
import { closeAdcReferenceModal, isAdcReferenceModalOpen } from './store';

interface AdcRefRow {
  badgeClass: string;
  range: string;
  label: string;
  desc: string;
}

interface AdcRefSection {
  title: string;
  hintPrefix?: string;
  hintBold?: string;
  hintSuffix?: string;
  rows: readonly AdcRefRow[];
}

function getAirSensorSection(adcProfile: AdcProfileKind): AdcRefSection {
  if (adcProfile === 'vaz_can_map') {
    return {
      title: 'ДАД — датчик абсолютного давления (М86 / М74 MAP / М74.8 / М74.9)',
      hintPrefix: 'Питание 5.0\u00A0В, зависит от атмосферного давления и разрежения:',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '3.60–4.35\u00A0В',
          label: 'Заглушен (100 кПа):',
          desc: ' Атмосферное давление на впуске'
        },
        {
          badgeClass: 'badge-health-ok',
          range: '1.00–1.80\u00A0В',
          label: 'Холостой ход:',
          desc: ' Нормальное разрежение 28–38 кПа'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '<0.20 / >4.85\u00A0В',
          label: 'Обрыв или КЗ:',
          desc: ' Выход сигнала за рабочий диапазон датчика'
        }
      ]
    };
  }
  if (adcProfile === 'vaz_can_freq_maf') {
    return {
      title: 'ДМРВ — частотный датчик (М74 / М75 / М74М / ME17.9.7)',
      hintPrefix: 'Измеряется период выходного импульса в микросекундах (',
      hintBold: 'мкс',
      hintSuffix: '):',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '500–1050\u00A0мкс',
          label: 'Заглушен:',
          desc: ' Нулевой расход воздуха (~500–530 мкс Bosch HFM7 ME17.9.7; ~700–1050 мкс М74/М75)'
        },
        {
          badgeClass: 'badge-health-ok',
          range: '350–650\u00A0мкс',
          label: 'Холостой ход:',
          desc: ' Рабочий период при 8–12 кг/ч (общий рабочий диапазон ~200–1200 мкс)'
        },
        {
          badgeClass: 'badge-health-warn',
          range: '>2500\u00A0мкс',
          label: 'Завышен период:',
          desc: ' Проверьте питание, массу и разъём частотного ДМРВ'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '0\u00A0мкс',
          label: 'Нет сигнала:',
          desc: ' Обрыв цепи, питание или отказ элемента ДМРВ'
        }
      ]
    };
  }
  if (adcProfile === 'vaz_can_uds') {
    return {
      title: 'ДМРВ — аналоговый датчик (CAN UDS)',
      hintPrefix: 'Проверяется при включённом зажигании на ',
      hintBold: 'заглушенном двигателе',
      hintSuffix: ':',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '0.980–1.040\u00A0В',
          label: 'Норма (0 кг/ч):',
          desc: ' Рабочий датчик на заглушенном двигателе'
        },
        {
          badgeClass: 'badge-health-warn',
          range: '1.041–1.080\u00A0В',
          label: 'Повышен:',
          desc: ' Возможен износ или загрязнение чувствительного элемента'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '<0.50 / >1.15\u00A0В',
          label: 'Неисправен:',
          desc: ' Обрыв массы/питания или сильный износ датчика'
        }
      ]
    };
  }
  return {
    title: 'ДМРВ — датчик массового расхода воздуха (Bosch HFM5)',
    hintPrefix: 'Проверяется при включённом зажигании на ',
    hintBold: 'заглушенном двигателе',
    hintSuffix: ':',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '0.996–1.020\u00A0В',
        label: 'Идеал:',
        desc: ' Новый исправный датчик'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '1.021–1.035\u00A0В',
        label: 'Норма:',
        desc: ' Рабочий датчик с небольшим износом'
      },
      {
        badgeClass: 'badge-health-warn',
        range: '1.036–1.050\u00A0В',
        label: 'Износ:',
        desc: ' Показания завышены, возможен повышенный расход топлива'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '>\u00A01.050\u00A0В',
        label: 'Неисправен:',
        desc: ' Сильный износ элемента, рекомендуется замена датчика'
      }
    ]
  };
}

function getThrottleSection(adcProfile: AdcProfileKind): AdcRefSection {
  const isEgas =
    adcProfile === 'vaz_can_map' ||
    adcProfile === 'vaz_can_freq_maf' ||
    adcProfile === 'vaz_can_uds';
  if (isEgas) {
    return {
      title: 'ДПДЗ — электронная дроссельная заслонка (e-gas)',
      hintPrefix: 'Два встречных канала ДПДЗ1 + ДПДЗ2 (в сумме ~5.0\u00A0В):',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '0.45–1.00\u00A0В',
          label: 'Покой / ХХ (ДПДЗ1):',
          desc: ' Нормальное положение электронной заслонки на отпущенной педали'
        },
        {
          badgeClass: 'badge-health-info',
          range: 'до 4.60\u00A0В',
          label: '100% открытие:',
          desc: ' Плавный рост без провалов; ДПДЗ2 зеркально падает'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '<0.20 / >4.85\u00A0В',
          label: 'Отказ канала:',
          desc: ' Обрыв, КЗ или рассогласование дорожек заслонки'
        }
      ]
    };
  }
  return {
    title: 'ДПДЗ — датчик положения дроссельной заслонки',
    hintPrefix: 'Питание датчика 5.0\u00A0В (механический привод):',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '0.35–0.65\u00A0В',
        label: 'Закрыта (0%):',
        desc: ' Заводская норма на отпущенной педали газа'
      },
      {
        badgeClass: 'badge-health-warn',
        range: '0.66–0.75\u00A0В',
        label: 'Внимание:',
        desc: ' Перетянут трос газа или нагар в дроссельном узле'
      },
      {
        badgeClass: 'badge-health-info',
        range: 'до 4.70\u00A0В',
        label: '100% газ:',
        desc: ' Полное открытие дроссельной заслонки'
      }
    ]
  };
}

function getO2Section(adcProfile: AdcProfileKind): AdcRefSection {
  if (adcProfile === 'vaz_r83') {
    return {
      title: 'Потенциометр СО (R83) и датчик неровной дороги',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '0.50–4.50\u00A0В',
          label: 'Потенциометр СО:',
          desc: ' Рабочий диапазон регулировки качества смеси (без ДК)'
        },
        {
          badgeClass: 'badge-health-ok',
          range: '~2.50\u00A0В',
          label: 'Неровная дорога:',
          desc: ' Норма на стоящем автомобиле'
        }
      ]
    };
  }
  return {
    title: 'ДК1 / ДК2 (Лямбда 1/2) и датчик неровной дороги (ДНД)',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '0.10–0.90\u00A0В',
        label: 'Лямбда 1:',
        desc: ' Плавно меняется вокруг 0.45\u00A0В при работе двигателя'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '0.55–0.78\u00A0В',
        label: 'Лямбда 2:',
        desc: ' Ровный сигнал при исправном катализаторе'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '~2.50\u00A0В',
        label: 'Неровная дорога:',
        desc: ' Норма на стоящем автомобиле'
      }
    ]
  };
}

function buildAdcReferenceSections(adcProfile: AdcProfileKind): readonly AdcRefSection[] {
  return [
    getAirSensorSection(adcProfile),
    getThrottleSection(adcProfile),
    {
      title: 'Бортовая сеть и генератор',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '12.4–12.8\u00A0В',
          label: 'Заглушен:',
          desc: ' Нормальный заряд аккумулятора'
        },
        {
          badgeClass: 'badge-health-ok',
          range: '13.8–14.7\u00A0В',
          label: 'Работает (генератор):',
          desc: ' Нормальная зарядка под нагрузкой'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '<\u00A013.2\u00A0В',
          label: 'Недозаряд:',
          desc: ' Износ щёток генератора, диодного моста или слабый ремень'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '>\u00A014.7\u00A0В',
          label: 'Перезаряд:',
          desc: ' Неисправен регулятор напряжения генератора'
        }
      ]
    },
    {
      title: 'ДТОЖ и ДТВ — датчики температуры ОЖ и впуска',
      hintPrefix: 'Проверка целостности проводки и датчика:',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '0.20–4.80\u00A0В',
          label: 'Норма:',
          desc: ' Рабочий диапазон от -40°C до +130°C'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '>\u00A04.80\u00A0В',
          label: 'Обрыв цепи:',
          desc: ' Около 5.0\u00A0В — обрыв провода или снят разъём датчика'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '<\u00A00.20\u00A0В',
          label: 'Замыкание на массу:',
          desc: ' Короткое замыкание сигнального провода на кузов'
        }
      ]
    },
    getO2Section(adcProfile),
    {
      title: 'Нагреватели ДК1 / ДК2 и клапан продувки адсорбера (КПА)',
      rows: [
        {
          badgeClass: 'badge-health-ok',
          range: '4–30\u00A0Ом',
          label: 'Подогрев в норме:',
          desc: ' Исправная спираль подогрева датчика кислорода'
        },
        {
          badgeClass: 'badge-health-warn',
          range: '31–60\u00A0Ом',
          label: 'Повышенное сопротивление:',
          desc: ' Окисление разъёма или износ нагревателя'
        },
        {
          badgeClass: 'badge-health-danger',
          range: '>60 / <4\u00A0Ом',
          label: 'Обрыв или замыкание:',
          desc: ' Неисправность цепи подогрева датчика кислорода'
        },
        {
          badgeClass: 'badge-health-ok',
          range: '0–14.8\u00A0В',
          label: 'Клапан продувки адсорбера:',
          desc: ' Нормальное напряжение управления клапаном'
        }
      ]
    }
  ];
}

export interface AdcReferenceModalProps {
  adcProfile?: AdcProfileKind;
}

export function AdcReferenceModal({ adcProfile = 'm73_hfm5' }: AdcReferenceModalProps) {
  const isOpen = isAdcReferenceModalOpen.value;
  const sections = buildAdcReferenceSections(adcProfile);

  const modalNode = (
    // biome-ignore lint/a11y/useKeyWithClickEvents: закрытие по Escape обрабатывается централизованно
    <div
      id="modalAdcReference"
      class={isOpen ? 'modal-backdrop open' : 'modal-backdrop'}
      role="dialog"
      aria-modal="true"
      aria-labelledby="adcRefModalTitle"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          closeAdcReferenceModal();
        }
      }}
    >
      <div class="glass-modal adc-ref-sheet">
        <div class="modal-header">
          <div class="modal-title" id="adcRefModalTitle">
            Справочник норм датчиков
          </div>
          <button
            id="btnCloseAdcRef"
            class="modal-close-btn"
            type="button"
            aria-label="Закрыть"
            onClick={() => closeAdcReferenceModal()}
          >
            &times;
          </button>
        </div>

        <div class="modal-body adc-ref-body">
          {sections.map((section) => (
            <div key={section.title} class="adc-ref-section">
              <div class="adc-ref-title">{section.title}</div>
              {section.hintPrefix ? (
                <div class="adc-ref-hint">
                  {section.hintPrefix}
                  {section.hintBold ? <b>{section.hintBold}</b> : null}
                  {section.hintSuffix ?? ''}
                </div>
              ) : null}
              <div class="adc-ref-table">
                {section.rows.map((row) => (
                  <div key={`${section.title}-${row.range}-${row.label}`} class="adc-ref-row">
                    <span class={`badge-health ${row.badgeClass}`}>{row.range}</span>
                    <span>
                      <b>{row.label}</b>
                      {row.desc}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
}
