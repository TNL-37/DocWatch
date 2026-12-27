import { assertEquals } from 'jsr:@std/assert@1';
import type { SheetDiffEntry } from './diffEngine.ts';
import {
  colLettersToIndex,
  containsNeedle,
  matchCellRule,
  matchFormulaRule,
  matchRowRule,
  parseSheetPrefix,
  sheetMatches,
  type WatchRuleRow
} from './watchlist.ts';

function rule(overrides: Partial<WatchRuleRow> & Pick<WatchRuleRow, 'rule_type' | 'pattern'>): WatchRuleRow {
  return {
    id: 'r-1',
    rule_type: overrides.rule_type,
    pattern: overrides.pattern,
    sheet_name: overrides.sheet_name ?? null,
    label: overrides.label ?? null,
    case_sensitive: overrides.case_sensitive ?? false,
    enabled: overrides.enabled ?? true
  };
}

function entry(overrides: Partial<SheetDiffEntry>): SheetDiffEntry {
  return {
    kind: overrides.kind ?? 'edited',
    sheetTitle: overrides.sheetTitle ?? 'Sheet1',
    cellRef: overrides.cellRef ?? 'A1',
    row: overrides.row ?? 1,
    col: overrides.col ?? 0,
    oldValue: overrides.oldValue,
    newValue: overrides.newValue,
    oldFormula: overrides.oldFormula,
    newFormula: overrides.newFormula
  };
}

Deno.test('colLettersToIndex converts Excel columns accurately', () => {
  assertEquals(colLettersToIndex('A'), 0);
  assertEquals(colLettersToIndex('a'), 0);
  assertEquals(colLettersToIndex('Z'), 25);
  assertEquals(colLettersToIndex('AA'), 26);
  assertEquals(colLettersToIndex('AZ'), 51);
});

Deno.test('parseSheetPrefix handles plain, unquoted, and quoted sheet names', () => {
  assertEquals(parseSheetPrefix('A1'), { sheet: null, rest: 'A1' });
  assertEquals(parseSheetPrefix('Sheet1!A1:B2'), { sheet: 'Sheet1', rest: 'A1:B2' });
  assertEquals(parseSheetPrefix("'Sheet 1'!A1:B2"), { sheet: 'Sheet 1', rest: 'A1:B2' });
  assertEquals(sheetMatches('Sheet 1', 'sheet 1'), true);
  assertEquals(sheetMatches('Sheet 1', 'Sheet 2'), false);
  assertEquals(sheetMatches(null, 'Anything'), true);
});

Deno.test('matchCellRule handles single cells, ranges, absolute refs, sheets, and invalid inputs', () => {
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1' }), entry({ row: 1, col: 0 })), true);
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1' }), entry({ row: 2, col: 0 })), false);
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: '$B$3' }), entry({ row: 3, col: 1 })), true);

  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1:C5' }), entry({ row: 1, col: 0 })), true);
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1:C5' }), entry({ row: 5, col: 2 })), true);
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1:C5' }), entry({ row: 6, col: 0 })), false);
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'A1:C5' }), entry({ row: 2, col: 3 })), false);

  // Reversed range order still matches interior cell
  assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: 'C5:A1' }), entry({ row: 3, col: 1 })), true);

  // Quoted sheet prefix
  const quoted = rule({ rule_type: 'cell', pattern: "'Sheet 1'!A1:B2" });
  assertEquals(matchCellRule(quoted, entry({ sheetTitle: 'Sheet 1', row: 2, col: 1 })), true);
  assertEquals(matchCellRule(quoted, entry({ sheetTitle: 'Sheet 2', row: 2, col: 1 })), false);

  // Invalid inputs never match
  for (const bad of ['', 'XYZ', '123', 'A1:B', 'A1:']) {
    assertEquals(matchCellRule(rule({ rule_type: 'cell', pattern: bad }), entry({ row: 1, col: 0 })), false);
  }
});

Deno.test('matchRowRule handles single rows, ranges, row prefixes, sheets, and invalid inputs', () => {
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '4' }), entry({ row: 4, col: 9 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '4' }), entry({ row: 5, col: 0 })), false);

  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '3-7' }), entry({ row: 3 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '3-7' }), entry({ row: 7 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '3-7' }), entry({ row: 8 })), false);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: '3:7' }), entry({ row: 5 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: 'rows 3-7' }), entry({ row: 6 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: "'Sheet 1'!3-7" }), entry({ sheetTitle: 'Sheet 1', row: 4 })), true);
  assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: "'Sheet 1'!3-7" }), entry({ sheetTitle: 'Other', row: 4 })), false);

  for (const bad of ['', 'abc', '3-', 'A1']) {
    assertEquals(matchRowRule(rule({ rule_type: 'row', pattern: bad }), entry({ row: 3 })), false);
  }
});

Deno.test('containsNeedle and matchFormulaRule honor case sensitivity and wildcards', () => {
  assertEquals(containsNeedle('Approved Budget', 'approved', false), true);
  assertEquals(containsNeedle('Approved Budget', 'approved', true), false);
  assertEquals(containsNeedle(undefined, 'a', false), false);

  const fEntry = entry({ kind: 'formula_changed', sheetTitle: 'Calc', oldFormula: '=SUM(A1:A5)', newFormula: '=SUM(A1:A6)' });
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: '*' }), fEntry), true);
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: 'any' }), fEntry), true);
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: 'sum' }), fEntry), true);
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: 'sum', case_sensitive: true }), fEntry), false);
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: '*', sheet_name: 'Other' }), fEntry), false);
  assertEquals(matchFormulaRule(rule({ rule_type: 'formula', pattern: '*' }), entry({ oldValue: '1', newValue: '2' })), false);
});
