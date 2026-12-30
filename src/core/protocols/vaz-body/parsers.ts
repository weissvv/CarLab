/**
 * Агрегатор парсеров живых параметров кузовных и вспомогательных блоков ВАЗ / LADA.
 */

import { parseAmtZfCanFrames, parseJatcoAyk3CanFrames } from '../vaz-transmission-params';
import { _decodeCanIdent, _extractCanNegativeResponse, _extractCanPayload } from './codec';
import {
  parseAbsB53,
  parseAbsB80,
  parseAbsB81,
  parseAbsB90,
  parseAbsB90Can,
  parseAbsEspVestaCan
} from './parsers-abs';
import {
  parseBcmGrantaCan,
  parseBcmKalinaNorma,
  parseBcmPriora,
  parseBcmPrioraMdvButtons
} from './parsers-bcm';
import {
  parseCcsHalla,
  parseCcsKalina,
  parseCcsPanasonic,
  parseCcsPriora,
  parseCcsVestaCan,
  parseCcsVisteonLuxCan,
  parseCcsVisteonSuperluxCan
} from './parsers-climate';
import {
  parseEpsAviaagr,
  parseEpsAvtel,
  parseEpsKemz,
  parseEpsMando,
  parseEpsSever,
  parseEpsVestaCan
} from './parsers-eps';
import {
  parseSrsAcu3,
  parseSrsLargus,
  parseSrsTakataCan,
  parseSrsXrayLargus2Can
} from './parsers-srs';
import type { VazBodyModule, VazBodyParamItem } from './types';

export const VazBodyFrameParsers = {
  parseAbsB53,
  parseAbsB80,
  parseAbsB81,
  parseAbsB90,
  parseAbsB90Can,
  parseAbsEspVestaCan,
  parseEpsKemz,
  parseEpsAvtel,
  parseEpsSever,
  parseEpsAviaagr,
  parseEpsMando,
  parseEpsVestaCan,
  parseCcsKalina,
  parseCcsPriora,
  parseCcsPanasonic,
  parseCcsHalla,
  parseCcsVisteonLuxCan,
  parseCcsVisteonSuperluxCan,
  parseCcsVestaCan,
  parseSrsAcu3,
  parseSrsLargus,
  parseSrsTakataCan,
  parseSrsXrayLargus2Can,
  parseBcmPrioraMdvButtons,
  parseBcmPriora,
  parseBcmKalinaNorma,
  parseBcmGrantaCan,
  parseAmtZfCan(frames: Record<string, string>): VazBodyParamItem[] {
    return parseAmtZfCanFrames(frames);
  },

  /** АКПП Jatco AY-K3 CAN (7E1/7E9): парсер многокадрового ответа `21 01` -> `61 01 ...` */
  parseJatcoAyk3Can(frames: Record<string, string>, paramGroupId?: string): VazBodyParamItem[] {
    return parseJatcoAyk3CanFrames(frames, paramGroupId);
  },

  /**
   * Стандартный безопасный UDS-парсер паспортных DID (ISO 14229-1 `22 F1xx`):
   *  - `22F187` — каталожный номер детали (Spare Part Number)
   *  - `22F190` — VIN автомобиля
   *  - `22F194` — номер ПО поставщика
   *  - `22F195` — версия ПО поставщика
   *  - `22F18A` — код поставщика
   * Неподдержанные (`7F 22 xx`, `NO DATA`) и пустые (`00`/`FF`) DID грациозно пропускаются.
   */
  parseUdsIdentCan(frames: Record<string, string>, rxId?: string): VazBodyParamItem[] {
    const specs: ReadonlyArray<{
      cmd: string;
      id: string;
      label: string;
      didHi: number;
      didLo: number;
    }> = [
      {
        cmd: '22F187',
        id: 'uds_part_number',
        label: 'Каталожный номер',
        didHi: 0xf1,
        didLo: 0x87
      },
      { cmd: '22F190', id: 'uds_vin', label: 'VIN автомобиля', didHi: 0xf1, didLo: 0x90 },
      { cmd: '22F194', id: 'uds_sw_number', label: 'Номер прошивки', didHi: 0xf1, didLo: 0x94 },
      { cmd: '22F195', id: 'uds_sw_version', label: 'Версия прошивки', didHi: 0xf1, didLo: 0x95 },
      {
        cmd: '22F18A',
        id: 'uds_supplier',
        label: 'Код производителя',
        didHi: 0xf1,
        didLo: 0x8a
      }
    ];
    const out: VazBodyParamItem[] = [];
    for (const spec of specs) {
      const raw = frames[spec.cmd];
      if (!raw || _extractCanNegativeResponse(raw, '22')) continue;
      const payload = _extractCanPayload(raw, '22', 0x62, spec.didHi, spec.didLo, rxId);
      if (!payload) continue;
      const decoded = _decodeCanIdent(payload, spec.cmd);
      if (!decoded) continue;
      out.push({
        id: spec.id,
        label: spec.label,
        value: decoded,
        status: 'info',
        category: 'Паспорт блока'
      });
    }
    return out;
  },

  /** Диспетчер парсинга по parserKind модуля */
  parseForModule(
    mod: VazBodyModule,
    frames: Record<string, string>,
    paramGroupId?: string
  ): VazBodyParamItem[] {
    switch (mod.parserKind) {
      case 'amt_zf_can':
        return this.parseAmtZfCan(frames);
      case 'at_jatco_can':
        return this.parseJatcoAyk3Can(frames, paramGroupId);
      case 'abs_b53':
        return this.parseAbsB53(frames);
      case 'abs_b80':
        return this.parseAbsB80(frames);
      case 'abs_b81':
        return this.parseAbsB81(frames);
      case 'abs_b90':
        return this.parseAbsB90(frames);
      case 'abs_b90_can':
        return this.parseAbsB90Can(frames);
      case 'abs_esp_vesta_can':
        return this.parseAbsEspVestaCan(frames);
      case 'eps_kemz':
        return this.parseEpsKemz(frames['2101'] || '');
      case 'eps_avtel':
        return this.parseEpsAvtel(frames['2101'] || '');
      case 'eps_sever':
        return this.parseEpsSever(frames['2101'] || '');
      case 'eps_aviaagr':
        return this.parseEpsAviaagr(frames['2101'] || '');
      case 'eps_mando':
        return this.parseEpsMando(frames['21C2'] || '');
      case 'eps_vesta_can':
        return this.parseEpsVestaCan(frames);
      case 'ccs_kalina':
        return this.parseCcsKalina(frames['2101'] || '');
      case 'ccs_priora':
        return this.parseCcsPriora(frames['2101'] || '');
      case 'ccs_panasonic':
        return this.parseCcsPanasonic(frames['2101'] || '');
      case 'ccs_halla':
        return this.parseCcsHalla(frames['2101'] || '');
      case 'ccs_visteon_lux_can':
        return this.parseCcsVisteonLuxCan(frames);
      case 'ccs_visteon_superlux_can':
        return this.parseCcsVisteonSuperluxCan(frames);
      case 'ccs_vesta_can':
        return this.parseCcsVestaCan(frames);
      case 'srs_acu3':
        return this.parseSrsAcu3(frames);
      case 'srs_largus':
        return this.parseSrsLargus(frames);
      case 'srs_takata_can':
        return this.parseSrsTakataCan(frames, mod.rxId);
      case 'srs_xray_largus2_can':
        return this.parseSrsXrayLargus2Can(frames);
      case 'bcm_priora':
        return this.parseBcmPriora(frames['2101'] || '');
      case 'bcm_kalina_norma':
        return this.parseBcmKalinaNorma(frames);
      case 'bcm_granta_can':
        return this.parseBcmGrantaCan(frames);
      case 'uds_ident_can':
        return this.parseUdsIdentCan(frames, mod.rxId);
      case 'srs_none':
      case 'trans_none':
      case 'eps_none':
      case 'ccs_visteon_lux_none':
        return [];
    }
  }
};
