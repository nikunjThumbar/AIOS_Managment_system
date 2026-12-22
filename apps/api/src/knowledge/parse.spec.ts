import { describe, expect, it } from 'vitest';
import { strToU8 } from 'fflate';
import {
  detectKind,
  extractFileText,
  MAX_FILE_BYTES,
  ParseError,
  titleFromFileName,
} from './parse.js';
import { makeDocx, makePdf } from '../../test/helpers/files.js';

const reason = async (name: string, bytes: Uint8Array) => {
  try {
    await extractFileText(name, bytes);
  } catch (e) {
    expect(e).toBeInstanceOf(ParseError);
    return (e as Error).message;
  }
  throw new Error('expected a ParseError');
};

describe('reading uploaded files', () => {
  it('reads text, markdown and csv files', async () => {
    expect(
      (await extractFileText('notes.txt', strToU8('Hello\r\n\r\n\r\nWorld')))
        .text,
    ).toBe('Hello\n\nWorld');
    expect(
      await extractFileText('readme.md', strToU8('# Title')),
    ).toMatchObject({ text: '# Title', mediaType: 'text/markdown' });
    expect(
      (await extractFileText('data.csv', strToU8('name,city\nAnna,Paris')))
        .mediaType,
    ).toBe('text/csv');
  });

  it('reads a real PDF', async () => {
    const r = await extractFileText(
      'policy.pdf',
      makePdf([
        'Refund policy',
        'Customers may request a refund within 14 days.',
      ]),
    );
    expect(r.kind).toBe('pdf');
    expect(r.text).toContain('Refund policy');
    expect(r.text).toContain('within 14 days');
  });

  it('reads a real Word file', async () => {
    const r = await extractFileText(
      'handbook.docx',
      makeDocx(['Annual leave', 'Employees receive 25 days & more.']),
    );
    expect(r.kind).toBe('docx');
    expect(r.text).toBe('Annual leave\n\nEmployees receive 25 days & more.');
  });

  it('decides by the bytes: a PDF with the wrong name is still read, a fake PDF or Word file is refused', async () => {
    expect(
      (await extractFileText('policy.bin', makePdf(['Hidden in plain sight'])))
        .text,
    ).toContain('Hidden in plain sight');
    expect(await reason('fake.pdf', strToU8('just text pretending'))).toMatch(
      /not a valid PDF/,
    );
    expect(await reason('fake.docx', strToU8('just text pretending'))).toMatch(
      /not a real Word/,
    );
  });

  it('refuses what it cannot read, with a reason a person can act on', async () => {
    expect(
      await reason(
        'old.doc',
        new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2, 3]),
      ),
    ).toMatch(/save it as \.docx/);
    expect(
      await reason('tool.exe', new Uint8Array([0x4d, 0x5a, 0x90, 0])),
    ).toMatch(/not supported/);
    expect(
      await reason(
        'image.txt',
        new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1]),
      ),
    ).toMatch(/binary/);
    expect(await reason('empty.txt', new Uint8Array())).toMatch(/empty/);
    expect(await reason('blank.txt', strToU8('   \n\n  '))).toMatch(
      /No readable text/,
    );
    expect(
      await reason('big.txt', new Uint8Array(MAX_FILE_BYTES + 1).fill(65)),
    ).toMatch(/too large/);
    expect(await reason('scan.pdf', makePdf([]))).toMatch(/scanned PDF/);
  });

  it('copes with a damaged PDF and a damaged Word file', async () => {
    const pdf = makePdf(['x']);
    expect(await reason('broken.pdf', pdf.subarray(0, 40))).toMatch(
      /could not be read/,
    );
    const docx = makeDocx(['x']);
    expect(await reason('broken.docx', docx.subarray(0, 60))).toMatch(
      /could not be read/,
    );
  });

  it('reads older Windows text files', async () => {
    const latin = Uint8Array.from([
      ...strToU8('Caf'),
      0xe9,
      ...strToU8(' menu '.repeat(5)),
    ]); // "Café" in Windows-1252
    expect((await extractFileText('menu.txt', latin)).text).toContain('Café');
  });

  it('detects kinds and makes titles', () => {
    expect(detectKind('A.TXT', strToU8('x')).kind).toBe('text');
    expect(titleFromFileName('refund-policy_v2.pdf')).toBe('Refund policy v2');
    expect(titleFromFileName('.pdf')).toBe('Untitled');
  });
});
