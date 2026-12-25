/**
 * Модальное окно справочника эталонов и заводских допусков АЦП (Bosch / Итэлма М73).
 * Рендерится в document.body через портал с сохранением дизайна Liquid Glass.
 */

import { createPortal } from 'preact/compat';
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

const ADC_REFERENCE_SECTIONS: readonly AdcRefSection[] = [
  {
    title: 'ДМРВ (Датчик массового расхода воздуха)',
    hintPrefix: 'Замеряется при включенном зажигании на ',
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
        desc: ' Рабочий датчик с небольшим налетом'
      },
      {
        badgeClass: 'badge-health-warn',
        range: '1.036–1.050\u00A0В',
        label: 'Износ:',
        desc: ' Дрейф нуля. Обогащение смеси, повышенный расход'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '>\u00A01.050\u00A0В',
        label: 'Неисправен:',
        desc: ' Критический износ кристалла. Требуется замена'
      }
    ]
  },
  {
    title: 'ДПДЗ (Датчик положения дросселя)',
    hintPrefix: 'Потенциометр с питанием 5.0\u00A0В:',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '0.35–0.65\u00A0В',
        label: 'Закрыт (0%):',
        desc: ' Заводская калибровка упора заслонки'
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
  },
  {
    title: 'Бортовая сеть и генератор',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '12.4–12.8\u00A0В',
        label: 'Покой (АКБ):',
        desc: ' Нормальный заряд батареи'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '13.8–14.7\u00A0В',
        label: 'Работа (Генератор):',
        desc: ' Нормальный цикл зарядки под нагрузкой'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '<\u00A013.2\u00A0В',
        label: 'Недозаряд:',
        desc: ' Износ щеток генератора, диодного моста или ремня'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '>\u00A014.7\u00A0В',
        label: 'Перезаряд:',
        desc: ' Пробит регулятор напряжения генератора'
      }
    ]
  },
  {
    title: 'ДТОЖ и ДТВ (Терморезисторы)',
    hintPrefix: 'Цепи подтяжки 5.0\u00A0В через сопротивление ЭБУ:',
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
        desc: ' Опорные 5.0\u00A0В (обрыв провода датчика)'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '<\u00A00.20\u00A0В',
        label: 'КЗ на массу:',
        desc: ' Замыкание сигнального провода на корпус'
      }
    ]
  },
  {
    title: 'ДК1, ДК2 и ДНД',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '0.10–0.90\u00A0В',
        label: 'ДК1 (регулирование):',
        desc: ' Переключение вокруг опорных 0.45\u00A0В'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '0.55–0.78\u00A0В',
        label: 'ДК2 (катализатор):',
        desc: ' Ровный уровень исправного нейтрализатора'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '~2.50\u00A0В',
        label: 'ДНД (покой 0g):',
        desc: ' Опорный уровень датчика неровной дороги'
      }
    ]
  },
  {
    title: 'Нагреватели ДК1 / ДК2 и клапан КПА',
    rows: [
      {
        badgeClass: 'badge-health-ok',
        range: '4–30\u00A0Ом',
        label: 'Нагреватель ОК:',
        desc: ' Исправная спираль подогрева лямбда-зонда'
      },
      {
        badgeClass: 'badge-health-warn',
        range: '31–60\u00A0Ом',
        label: 'Высокое сопр.:',
        desc: ' Окисление разъёма или деградация нагревателя'
      },
      {
        badgeClass: 'badge-health-danger',
        range: '>60 / <4\u00A0Ом',
        label: 'Обрыв или КЗ:',
        desc: ' Неисправность цепи нагревателя ДК'
      },
      {
        badgeClass: 'badge-health-ok',
        range: '0–14.8\u00A0В',
        label: 'КПА норма:',
        desc: ' Импульсное напряжение в цепи продувки адсорбера'
      }
    ]
  }
];

export function AdcReferenceModal() {
  const isOpen = isAdcReferenceModalOpen.value;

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
            Справочник допусков АЦП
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
          {ADC_REFERENCE_SECTIONS.map((section) => (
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
