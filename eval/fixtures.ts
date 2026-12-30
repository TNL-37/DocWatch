import type {
  FileSnapshot,
  SheetTab,
  SpreadsheetSnapshot,
  TextBlock,
  TextSnapshot
} from '../supabase/functions/_shared/snapshot.ts';

export interface EvalFixture {
  id: string;
  category: 'text' | 'spreadsheet' | 'overflow';
  description: string;
  before: FileSnapshot;
  after: FileSnapshot;
  expectedSignals: string[];
  expectOverflow?: {
    inlineMax: number;
    minTotalEntries: number;
  };
}

function textSnap(title: string, blocks: TextBlock[]): TextSnapshot {
  const charCount = blocks.reduce((sum, b) => sum + b.text.length, 0);
  return {
    kind: 'text',
    schemaVersion: 1,
    title,
    blocks,
    charCount
  };
}

function block(id: string, type: TextBlock['type'], text: string): TextBlock {
  return { id, type, text };
}

function sheetSnap(title: string, sheets: SheetTab[]): SpreadsheetSnapshot {
  return {
    kind: 'spreadsheet',
    schemaVersion: 1,
    title,
    sheets
  };
}

function makeTab(
  sheetId: string,
  title: string,
  index: number,
  rows: Array<{ r: number; cells: Array<{ c: number; v: string; f?: string }> }>
): SheetTab {
  let rowCount = 0;
  let colCount = 0;
  for (const row of rows) {
    if (row.r + 1 > rowCount) rowCount = row.r + 1;
    for (const cell of row.cells) {
      if (cell.c + 1 > colCount) colCount = cell.c + 1;
    }
  }
  return { sheetId, title, index, rowCount, colCount, rows };
}

const overflowBeforeBlocks: TextBlock[] = Array.from({ length: 250 }, (_, i) =>
  block(`b${i + 1}`, 'paragraph', `Line ${i + 1}`)
);
const overflowAfterBlocks: TextBlock[] = Array.from({ length: 250 }, (_, i) =>
  block(`b${i + 1}`, 'paragraph', `Updated ${i + 1}`)
);
const overflowExpectedSignals: string[] = [];
for (let i = 1; i <= 250; i += 1) {
  overflowExpectedSignals.push(`-Line ${i}`);
  overflowExpectedSignals.push(`+Updated ${i}`);
}

export const EVAL_FIXTURES: EvalFixture[] = [
  {
    id: 'text-identical',
    category: 'text',
    description: 'Identical text document produces zero changes',
    before: textSnap('Spec.docx', [
      block('h1', 'heading', 'Overview'),
      block('p1', 'paragraph', 'First paragraph stays the same.')
    ]),
    after: textSnap('Spec.docx', [
      block('h1', 'heading', 'Overview'),
      block('p1', 'paragraph', 'First paragraph stays the same.')
    ]),
    expectedSignals: []
  },
  {
    id: 'text-empty',
    category: 'text',
    description: 'Empty text snapshots produce zero changes',
    before: textSnap('Empty.txt', []),
    after: textSnap('Empty.txt', []),
    expectedSignals: []
  },
  {
    id: 'text-insert',
    category: 'text',
    description: 'Detects inserted heading and appended paragraph',
    before: textSnap('Notes.docx', [
      block('p1', 'paragraph', 'Alpha line')
    ]),
    after: textSnap('Notes.docx', [
      block('h1', 'heading', 'Summary'),
      block('p1', 'paragraph', 'Alpha line'),
      block('p2', 'paragraph', 'Beta closing')
    ]),
    expectedSignals: ['+Summary', '+Beta closing']
  },
  {
    id: 'text-delete',
    category: 'text',
    description: 'Detects deleted list item',
    before: textSnap('Tasks.docx', [
      block('l1', 'list_item', 'First task'),
      block('l2', 'list_item', 'Deprecated task'),
      block('l3', 'list_item', 'Final task')
    ]),
    after: textSnap('Tasks.docx', [
      block('l1', 'list_item', 'First task'),
      block('l3', 'list_item', 'Final task')
    ]),
    expectedSignals: ['-Deprecated task']
  },
  {
    id: 'text-edit',
    category: 'text',
    description: 'Detects single paragraph edit',
    before: textSnap('Plan.docx', [
      block('h1', 'heading', 'Schedule'),
      block('p1', 'paragraph', 'Deadline: Friday')
    ]),
    after: textSnap('Plan.docx', [
      block('h1', 'heading', 'Schedule'),
      block('p1', 'paragraph', 'Deadline: Monday')
    ]),
    expectedSignals: ['-Deadline: Friday', '+Deadline: Monday']
  },
  {
    id: 'text-mixed',
    category: 'text',
    description: 'Detects mixed removal, edit, and insertion across block types',
    before: textSnap('Mixed.docx', [
      block('h1', 'heading', 'Title'),
      block('p1', 'paragraph', 'Intro one'),
      block('l1', 'list_item', 'Remove me'),
      block('p2', 'paragraph', 'Old target'),
      block('t1', 'table_row', 'Row A | 10')
    ]),
    after: textSnap('Mixed.docx', [
      block('h1', 'heading', 'Title'),
      block('p1', 'paragraph', 'Intro one'),
      block('p2', 'paragraph', 'New target'),
      block('t1', 'table_row', 'Row A | 10'),
      block('p3', 'paragraph', 'Added closing')
    ]),
    expectedSignals: ['-Remove me', '-Old target', '+New target', '+Added closing']
  },
  {
    id: 'text-overflow-250',
    category: 'overflow',
    description: '250 edited blocks cap inline payload at 200 while preserving full payload',
    before: textSnap('Large.docx', overflowBeforeBlocks),
    after: textSnap('Large.docx', overflowAfterBlocks),
    expectedSignals: overflowExpectedSignals,
    expectOverflow: {
      inlineMax: 200,
      minTotalEntries: 250
    }
  },
  {
    id: 'sheet-identical',
    category: 'spreadsheet',
    description: 'Identical spreadsheet produces zero changes',
    before: sheetSnap('Budget.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Item' }, { c: 1, v: 'Cost' }] },
        { r: 1, cells: [{ c: 0, v: 'Paper' }, { c: 1, v: '100' }] }
      ])
    ]),
    after: sheetSnap('Budget.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Item' }, { c: 1, v: 'Cost' }] },
        { r: 1, cells: [{ c: 0, v: 'Paper' }, { c: 1, v: '100' }] }
      ])
    ]),
    expectedSignals: []
  },
  {
    id: 'sheet-cell-edit',
    category: 'spreadsheet',
    description: 'Detects numeric value edit in Sheet1!B2',
    before: sheetSnap('Budget.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Item' }, { c: 1, v: 'Cost' }] },
        { r: 1, cells: [{ c: 0, v: 'Paper' }, { c: 1, v: '100' }] }
      ])
    ]),
    after: sheetSnap('Budget.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Item' }, { c: 1, v: 'Cost' }] },
        { r: 1, cells: [{ c: 0, v: 'Paper' }, { c: 1, v: '125' }] }
      ])
    ]),
    expectedSignals: ['val:Sheet1!R2C1:100->125']
  },
  {
    id: 'sheet-cell-add-remove',
    category: 'spreadsheet',
    description: 'Detects removed cell A1 and added cell A2',
    before: sheetSnap('List.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Old' }, { c: 1, v: 'Keep' }] }
      ])
    ]),
    after: sheetSnap('List.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 1, v: 'Keep' }] },
        { r: 1, cells: [{ c: 0, v: 'New' }] }
      ])
    ]),
    expectedSignals: ['del:Sheet1!R1C0:Old', 'add:Sheet1!R2C0:New']
  },
  {
    id: 'sheet-formula-change',
    category: 'spreadsheet',
    description: 'Detects formula change even when computed value stays equal',
    before: sheetSnap('Totals.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: '4' }, { c: 1, v: '6' }, { c: 2, v: '10', f: '=A1+A2' }] }
      ])
    ]),
    after: sheetSnap('Totals.xlsx', [
      makeTab('s1', 'Sheet1', 0, [
        { r: 0, cells: [{ c: 0, v: '4' }, { c: 1, v: '6' }, { c: 2, v: '10', f: '=SUM(A1:A2)' }] }
      ])
    ]),
    expectedSignals: ['formula:Sheet1!R1C2:=A1+A2->=SUM(A1:A2)']
  },
  {
    id: 'sheet-tabs-add-remove',
    category: 'spreadsheet',
    description: 'Detects added Q2 tab (and its cells) plus removed Archive tab',
    before: sheetSnap('Tabs.xlsx', [
      makeTab('s1', 'Main', 0, [{ r: 0, cells: [{ c: 0, v: '1' }] }]),
      makeTab('s2', 'Archive', 1, [{ r: 0, cells: [{ c: 0, v: 'old' }] }])
    ]),
    after: sheetSnap('Tabs.xlsx', [
      makeTab('s1', 'Main', 0, [{ r: 0, cells: [{ c: 0, v: '1' }] }]),
      makeTab('s3', 'Q2', 1, [{ r: 0, cells: [{ c: 0, v: '2' }] }])
    ]),
    expectedSignals: ['sheet:+Q2', 'sheet:-Archive', 'add:Q2!R1C0:2']
  },
  {
    id: 'sheet-mixed',
    category: 'spreadsheet',
    description: 'Detects mixed value edit, formula change, and added tab with cell',
    before: sheetSnap('Quarter.xlsx', [
      makeTab('s1', 'Q1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Rev' }, { c: 1, v: '50' }, { c: 2, v: '50', f: '=B1' }] }
      ])
    ]),
    after: sheetSnap('Quarter.xlsx', [
      makeTab('s1', 'Q1', 0, [
        { r: 0, cells: [{ c: 0, v: 'Rev' }, { c: 1, v: '75' }, { c: 2, v: '75', f: '=SUM(B1:B1)' }] }
      ]),
      makeTab('s2', 'Summary', 1, [{ r: 0, cells: [{ c: 0, v: 'OK' }] }])
    ]),
    expectedSignals: [
      'val:Q1!R1C1:50->75',
      'val:Q1!R1C2:50->75',
      'formula:Q1!R1C2:=B1->=SUM(B1:B1)',
      'sheet:+Summary',
      'add:Summary!R1C0:OK'
    ]
  }
];
