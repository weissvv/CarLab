/**
 * Регрессионные тесты FormulaEngine и UnitConverter.
 */

import assert from 'node:assert';
import { test } from 'vitest';
import { FormulaEngine, UnitConverter } from '../src/core/formula-engine.ts';
import { BaseProtocol } from '../src/core/protocols/base.ts';
import { ItelmaM73Protocol } from '../src/core/protocols/m73.ts';
import {
  OSC_CHANNELS,
  SENSOR_DEFINITIONS,
  SensorRegistry,
  getObdExtraCsvSchema
} from '../src/core/sensors.ts';
import { makeFakeElm } from './helpers/test-env.js';

// 66. FormulaEngine & UnitConverter: безопасные формулы без eval и битовые сигналы OBDb
test('FormulaEngine evaluates Torque expressions and OBDb bit-level signals safely without eval', () => {
  const fe = new FormulaEngine();

  // RPM: ((A*256)+B)/4 -> 0x0D 0x20 = 3360 / 4 = 840
  assert.strictEqual(fe.evaluate('((A * 256) + B) / 4', [0x0D, 0x20]), 840);
  // Signed 8-bit: -10 * 0.75 = -7.5
  assert.strictEqual(fe.evaluate('signed(A, 8) * 0.75', [246]), -7.5);
  // Conditional + bit extraction
  assert.strictEqual(fe.evaluate('if(bit(A, 3), u16(B, C) / 10, -1)', [0x08, 0x01, 0x2C]), 30);
  assert.strictEqual(fe.evaluate('if(bit(A, 3), u16(B, C) / 10, -1)', [0x00, 0x01, 0x2C]), -1);
  // OBDb bit signal (12-bit signed starting at bit 4)
  // bytes = [0x0F, 0xF6] -> bits 4..15 = 0xFF6 = -10 signed -> * 0.5 + 10 = 5.0
  assert.strictEqual(fe.evaluateBitSignal([0x0F, 0xF6], { bix: 4, len: 12, sign: true, mul: 1, div: 2, add: 10 }), 5);

  // UnitConverter
  assert.strictEqual(Math.round(UnitConverter.convert(10, 'g/s', 'кг/ч')), 36);
  assert.strictEqual(Math.round(UnitConverter.convert(100, '°C', '°F')), 212);
  assert.strictEqual(Math.round(UnitConverter.convert(100, 'kPa', 'bar') * 10) / 10, 1);
});

// 78. P1 регрессии FormulaEngine и UnitConverter: BITS 32-bit unsigned, -2^2, 2^-3, валидация RPN и prototype-safe UnitConverter
test('P1 FormulaEngine & UnitConverter: unsigned 32-bit BITS, ^ vs unary minus precedence, RPN validation, prototype safety', () => {
  const fe = new FormulaEngine();

  // 32-bit unsigned BITS (бит 31 установлен -> не должен быть отрицательным)
  const bitsVal = fe.evaluate('BITS((A*16777216)+(B*65536)+(C*256)+D, 0, 32)', new Uint8Array([0x80, 0x00, 0x00, 0x01]));
  assert.strictEqual(bitsVal, 2147483649, `BITS(..., 0, 32) must return unsigned 2147483649, got ${bitsVal}`);

  // Приоритет унарного минуса и возведения в степень
  assert.strictEqual(fe.evaluate('-2^2', new Uint8Array([0])), -4, '-2^2 must evaluate to -4');
  assert.strictEqual(fe.evaluate('2^-3', new Uint8Array([0])), 0.125, '2^-3 must evaluate to 0.125');

  // Валидация битых выражений и арности
  for (const bad of ['A +', 'A B', 'ABS(1,)', 'IF()', '0x', 'MAX(10, ABS(1,))', 'A + '.repeat(200)]) {
    assert.throws(() => fe.compile(bad), `FormulaEngine.compile must reject invalid expression: "${bad.slice(0, 30)}"`);
  }

  // UnitConverter.convert без уязвимости Object.prototype
  const protoRes = UnitConverter.convert(100, 'constructor', 'bar');
  assert.strictEqual(protoRes, 100, 'UnitConverter.convert must safely ignore Object.prototype keys like "constructor"');
});

test('Core sensors registry and BaseProtocol capabilities schema act as single source of truth', () => {
  assert.ok(SENSOR_DEFINITIONS.length >= 45, 'SENSOR_DEFINITIONS must cover core and extended sensors');
  assert.strictEqual(Object.keys(OSC_CHANNELS).length, 25, 'OSC_CHANNELS must expose all 25 oscilloscope channels');
  assert.strictEqual(getObdExtraCsvSchema().length, 10, 'OBD-II extra CSV schema must expose all 10 extended columns');

  const reg = new SensorRegistry(SENSOR_DEFINITIONS);
  assert.strictEqual(reg.get('rpm')?.csvHeader, 'Обороты двигателя (об/мин)');
  assert.strictEqual(reg.get('mapKpa')?.osc?.channelId, 'mapKpa');

  const m73 = new ItelmaM73Protocol(makeFakeElm());
  assert.ok(m73 instanceof BaseProtocol, 'ItelmaM73Protocol must extend BaseProtocol');
  assert.strictEqual(m73.capabilities.adc, true);
  assert.strictEqual(m73.capabilities.vazBodyScan, false);
  assert.strictEqual(m73.capabilities.vagTp20, false);
});
