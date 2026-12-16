import { describe, expect, it } from 'vitest';
import { tdbCellStatus } from './tdbCellStatus';

describe('coloration conditionnelle des quatre TDB', () => {
  it.each(['DREN', 'CISCO', 'ZAP', 'École'])('limite le rouge aux colonnes du TDB %s', () => {
    for (const [indicator, value] of [['admis', 49], ['score', 9], ['abandon', 11]] as const) {
      expect(tdbCellStatus(value, { indicator, allowAttention: true })).toBe('attention');
      expect(tdbCellStatus(value, { indicator, allowAttention: false })).toBe('ok');
    }
  });
  it('conserve les données aberrantes et manquantes dans les comparaisons', () => {
    expect(tdbCellStatus(101, { indicator: 'admis', allowAttention: false })).toBe('review');
    expect(tdbCellStatus(-1, { indicator: 'abandon', allowAttention: false })).toBe('review');
    expect(tdbCellStatus(null, { indicator: 'score', allowAttention: false })).toBe('missing');
  });
  it('priorise les données manquantes, mais conserve les zéros réels', () => {
    for (const value of [null, undefined, '', '—', '-', 'ND', NaN, Infinity]) {
      expect(tdbCellStatus(value, { indicator: 'admis' })).toBe('missing');
    }
    expect(tdbCellStatus(0)).toBe('ok');
    expect(tdbCellStatus('0%', { indicator: 'admis' })).toBe('attention');
  });
  it('colore TBS, TBA, achèvement et promotion sous 50 % seulement', () => {
    for (const indicator of ['tbs', 'tba', 'achevement', 'promotion']) {
      expect(tdbCellStatus(49.9, { indicator })).toBe('attention');
      expect(tdbCellStatus(50, { indicator })).toBe('ok');
      expect(tdbCellStatus(99, { indicator })).toBe('ok');
    }
  });
  it('permet les taux bruts supérieurs à 100 % mais signale les taux bornés', () => {
    for (const indicator of ['tbs', 'tba']) expect(tdbCellStatus(120, { indicator, max: 100 })).toBe('ok');
    for (const indicator of ['achevement', 'promotion']) expect(tdbCellStatus(100.1, { indicator })).toBe('review');
  });
  it('TNS et TNA : rouge sous 50, jaune au-dessus de 100', () => {
    for (const indicator of ['tns', 'tna']) {
      expect(tdbCellStatus('49,9 %', { indicator })).toBe('attention');
      expect(tdbCellStatus(50, { indicator })).toBe('ok');
      expect(tdbCellStatus(100, { indicator })).toBe('ok');
      expect(tdbCellStatus(100.1, { indicator })).toBe('review');
    }
  });
  it('score moyen sur 20 : rouge sous 10, incohérence prioritaire', () => {
    expect(tdbCellStatus(9.9, { indicator: 'score' })).toBe('attention');
    expect(tdbCellStatus(10, { indicator: 'score' })).toBe('ok');
    expect(tdbCellStatus(20, { indicator: 'cepe_sm_mlg' })).toBe('ok');
    expect(tdbCellStatus(20.1, { indicator: 'cepe_sm_mlg' })).toBe('review');
    expect(tdbCellStatus(40, { indicator: 'ueas_sm' })).toBe('ok');
  });
  it('admis CEPE : rouge sous 50, jamais rouge à partir de 50', () => {
    expect(tdbCellStatus(49.9, { indicator: 'admis' })).toBe('attention');
    expect(tdbCellStatus(50, { indicator: 'admis' })).toBe('ok');
    expect(tdbCellStatus(100, { indicator: 'admis' })).toBe('ok');
    expect(tdbCellStatus(101, { indicator: 'admis' })).toBe('review');
  });
  it('redoublement et abandon : rouge strictement au-dessus de 10 %', () => {
    for (const indicator of ['redoublement', 'abandon']) {
      expect(tdbCellStatus(0, { indicator })).toBe('ok');
      expect(tdbCellStatus(10, { indicator })).toBe('ok');
      expect(tdbCellStatus(10.1, { indicator })).toBe('attention');
      expect(tdbCellStatus(-1, { indicator })).toBe('review');
      expect(tdbCellStatus(101, { indicator })).toBe('review');
    }
  });
  it('Ressources : interdit toujours le rouge et conserve jaune et bleu', () => {
    for (const indicator of ['admis', 'score', 'tns', 'redoublement', '']) {
      for (const value of [0, 9, 49, 75, 101]) {
        expect(tdbCellStatus(value, { indicator, section: 'ressources' })).not.toBe('attention');
      }
    }
    expect(tdbCellStatus(null, { section: 'ressources' })).toBe('missing');
    expect(tdbCellStatus('101%', { section: 'ressources' })).toBe('review');
    expect(tdbCellStatus(150, { section: 'ressources' })).toBe('ok');
    expect(tdbCellStatus('NON', { section: 'ressources' })).toBe('ok');
  });
});