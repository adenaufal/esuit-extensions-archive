import { strToU8, zipSync } from 'fflate';
import { brand } from '../brand';
import type { Session } from './messages';
import type { Item } from './types';

export type ExportFormat = 'csv' | 'json' | 'xlsx';
type Cell = string | number | null;

const XLSX_CELL_LIMIT = 32_767;
const XLSX_ROW_LIMIT = 1_048_576;

const columns: [header: string, value: (i: Item) => Cell][] = [
  ['id', (i) => i.id],
  ['platform', (i) => i.platform],
  ['kind', (i) => i.kind],
  ['url', (i) => i.url],
  ['created_at', (i) => i.createdAt],
  ['author_name', (i) => i.author.name],
  ['author_handle', (i) => i.author.handle],
  ['author_id', (i) => i.author.id],
  ['author_url', (i) => i.author.url],
  ['text', (i) => i.text],
  ['reaction', (i) => i.reaction],
  ['likes', (i) => i.metrics.likes],
  ['comments', (i) => i.metrics.comments],
  ['shares', (i) => i.metrics.shares],
  ['views', (i) => i.metrics.views],
  ['post_id', (i) => i.postId],
  ['parent_id', (i) => i.parentId],
  ['media_urls', (i) => i.media.map((m) => m.url).join('\n')],
];

const toRows = (items: Item[]): Cell[][] =>
  [columns.map(([header]) => header), ...items.map((i) => columns.map(([, value]) => value(i)))];

export function csvCell(value: Cell): string {
  if (value === null) return '';
  if (typeof value === 'number') return String(value);
  // A leading apostrophe stops spreadsheets from running scraped text as a formula.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export const toCsv = (items: Item[]): string =>
  `\uFEFF${toRows(items).map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`;

/** Text safe inside a worksheet's <t>: legal characters only, within Excel's cell limit. */
export function xmlText(value: string): string {
  let clean = value.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '');
  if (clean.length > XLSX_CELL_LIMIT) {
    clean = clean.slice(0, XLSX_CELL_LIMIT).replace(/[\uD800-\uDBFF]$/, '');
  }
  return clean
    // Excel reads _x0041_ as an escaped character, so literal ones need their underscore escaped.
    .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function columnName(index: number): string {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN_NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const PACKAGE_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

export function toXlsx(items: Item[]): Uint8Array<ArrayBuffer> {
  if (items.length + 1 > XLSX_ROW_LIMIT) throw new Error('Excel files hold at most 1,048,575 items. Use CSV instead.');
  const names = columns.map((_, i) => columnName(i));
  const sheetRows = toRows(items).map((row, r) => {
    const style = r === 0 ? ' s="1"' : '';
    const cells = row.map((value, c) => {
      if (value === null || value === '') return '';
      const ref = `${names[c]}${r + 1}`;
      return typeof value === 'number'
        ? `<c r="${ref}"><v>${value}</v></c>`
        : `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlText(value)}</t></is></c>`;
    });
    return `<row r="${r + 1}">${cells.join('')}</row>`;
  });

  const files: Record<string, string> = {
    '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${PACKAGE_TYPE}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${PACKAGE_TYPE}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${PACKAGE_TYPE}.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${MAIN_NS}" xmlns:r="${REL_NS}"><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rId1" Type="${REL_NS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL_NS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN_NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${MAIN_NS}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>${sheetRows.join('')}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, xml]) => [path, strToU8(XML + xml)])));
}

export function exportItems(items: Item[], format: ExportFormat): Blob {
  switch (format) {
    case 'csv': return new Blob([toCsv(items)], { type: 'text/csv;charset=utf-8' });
    case 'json': return new Blob([JSON.stringify(items, null, 2)], { type: 'application/json' });
    case 'xlsx': return new Blob([toXlsx(items)], { type: `${PACKAGE_TYPE}.sheet` });
  }
}

export function exportFilename(session: Session, format: ExportFormat): string {
  const label = session.label.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  const short = [...label].slice(0, 50).join('');
  const date = session.startedAt.slice(0, 10).replace(/[^\d-]/g, '');
  return `${[brand.slug, session.platform, short, date].filter(Boolean).join('_')}.${format}`;
}
