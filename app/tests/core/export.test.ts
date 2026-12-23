import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { csvCell, exportFilename, exportItems, toCsv, toXlsx, xmlText } from '../../src/core/export';
import { post } from './helpers';

describe('csv', () => {
  it('starts with a BOM and uses CRLF', () => {
    const csv = toCsv([post('1')]);
    expect(csv.startsWith('\uFEFFid,platform,kind,')).toBe(true);
    expect(csv.split('\r\n')).toHaveLength(3);
  });

  it.each([
    ['plain', 'plain'], ['a,b', '"a,b"'], ['say "hi"', '"say ""hi"""'], ['a\nb', '"a\nb"'],
    ['=1+1', "'=1+1"], ['+1', "'+1"], ['-1', "'-1"], ['@nasa', "'@nasa"], ['\tx', "'\tx"], ['\rx', '"\'\rx"'],
    ['=HYPERLINK("a","b")', '"\'=HYPERLINK(""a"",""b"")"'],
  ])('encodes %j', (input, output) => expect(csvCell(input)).toBe(output));

  it('keeps unknown counts empty and real zeros as 0', () => {
    expect([csvCell(null), csvCell(0)]).toEqual(['', '0']);
  });
});

describe('xlsx', () => {
  it('is a zip of well-formed XML that keeps long ids as text', () => {
    const id = '1234567890123456789';
    const files = unzipSync(toXlsx([post(id, { text: 'a < b & "c"\u0000\uD800 \u{1F600}', postId: id, metrics: { likes: 7, comments: null, shares: null, views: null } })]));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']));
    const docs = Object.entries(files).map(([name, data]) => [name, new DOMParser().parseFromString(strFromU8(data), 'application/xml')] as const);
    for (const [, doc] of docs) expect(doc.querySelector('parsererror')).toBeNull();
    const sheet = docs.find(([name]) => name.endsWith('sheet1.xml'))![1];
    const cell = (ref: string) => sheet.querySelector(`c[r="${ref}"]`);
    expect(cell('J2')?.textContent).toBe('a < b & "c" \u{1F600}');
    expect(cell('P2')?.getAttribute('t')).toBe('inlineStr');
    expect(cell('P2')?.textContent).toBe(id);
    expect(cell('L2')?.textContent).toBe('7');
    expect(cell('M2')).toBeNull();
  });

  it('respects the cell limit without cutting an emoji in half, and escapes Excel escapes', () => {
    expect(xmlText('x'.repeat(40_000))).toHaveLength(32_767);
    expect(xmlText(`${'x'.repeat(32_766)}\u{1F600}`)).toBe('x'.repeat(32_766));
    expect(xmlText('_x0041_')).toBe('_x005F_x0041_');
  });
});

it('exports JSON unchanged with the right type', () => {
  const items = [post('1')];
  const blob = exportItems(items, 'json');
  expect(blob.type).toBe('application/json');
  expect(blob.size).toBe(JSON.stringify(items, null, 2).length);
});

it('builds a safe filename', () => {
  const session = { id: 's', platform: 'x' as const, label: 'Posts from @nasa/../é', pageUrl: '', startedAt: '2026-01-02T03:04:05Z', updatedAt: '', count: 1 };
  expect(exportFilename(session, 'csv')).toBe('social-exporter_x_Posts-from-nasa-é_2026-01-02.csv');
});
