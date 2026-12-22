import { extractText as pdfExtractText, getDocumentProxy } from 'unpdf';
import mammoth from 'mammoth';
import { normalizeText } from './text.js';

/** Raised with a message that is fit to show the person who uploaded the file. */
export class ParseError extends Error {}

export const MAX_FILE_BYTES = 6 * 1024 * 1024;
export const MAX_TEXT_CHARS = 2_000_000;
const PARSE_TIMEOUT_MS = 25_000;

export type FileKind = 'pdf' | 'docx' | 'text';

const TEXT_EXTENSIONS = new Set([
  'txt',
  'md',
  'markdown',
  'csv',
  'tsv',
  'log',
  'json',
  'yaml',
  'yml',
]);
const MEDIA_TYPES: Record<FileKind, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain',
};

const extensionOf = (name: string) =>
  name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
const startsWith = (bytes: Uint8Array, ...sig: number[]) =>
  sig.every((b, i) => bytes[i] === b);

/** What kind of file this really is. The bytes decide, not the name, so a renamed program cannot pass as a document. */
export function detectKind(
  fileName: string,
  bytes: Uint8Array,
): { kind: FileKind; mediaType: string } {
  const ext = extensionOf(fileName);
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  if (head.includes('%PDF-'))
    return { kind: 'pdf', mediaType: MEDIA_TYPES.pdf };
  if (ext === 'pdf') throw new ParseError('This is not a valid PDF file.');
  if (ext === 'docx') {
    if (!startsWith(bytes, 0x50, 0x4b, 0x03, 0x04))
      throw new ParseError('This is not a real Word (.docx) file.');
    return { kind: 'docx', mediaType: MEDIA_TYPES.docx };
  }
  if (ext === 'doc')
    throw new ParseError(
      'Old Word (.doc) files are not supported. Open it in Word and save it as .docx, then upload it again.',
    );
  if (TEXT_EXTENSIONS.has(ext)) {
    if (bytes.subarray(0, 8192).includes(0))
      throw new ParseError('This looks like a binary file, not text.');
    return {
      kind: 'text',
      mediaType:
        ext === 'md' || ext === 'markdown'
          ? 'text/markdown'
          : ext === 'csv'
            ? 'text/csv'
            : 'text/plain',
    };
  }
  throw new ParseError(
    'This file type is not supported. Use PDF, Word (.docx), or text files (.txt, .md, .csv).',
  );
}

function withTimeout<T>(work: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new ParseError(
            `Reading the ${what} took too long. Try a smaller file.`,
          ),
        ),
      PARSE_TIMEOUT_MS,
    );
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not valid UTF-8: older Windows files are Windows-1252.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

async function readPdf(bytes: Uint8Array): Promise<string> {
  try {
    // pdf.js takes over the buffer it is given, so it gets its own copy.
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      const { text } = await pdfExtractText(pdf, { mergePages: true });
      return text;
    } finally {
      await (pdf as unknown as { destroy?: () => Promise<void> })
        .destroy?.()
        ?.catch?.(() => {});
    }
  } catch (e) {
    if ((e as Error).name === 'PasswordException')
      throw new ParseError(
        'This PDF is password-protected. Remove the password and upload it again.',
      );
    if (e instanceof ParseError) throw e;
    throw new ParseError('This PDF could not be read. It may be damaged.');
  }
}

async function readDocx(bytes: Uint8Array): Promise<string> {
  try {
    return (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value;
  } catch {
    throw new ParseError(
      'This Word file could not be read. It may be damaged or password-protected.',
    );
  }
}

/** The text of an uploaded file, cleaned, or a ParseError saying why it cannot be used. */
export async function extractFileText(
  fileName: string,
  bytes: Uint8Array,
): Promise<{ text: string; mediaType: string; kind: FileKind }> {
  if (!bytes.length) throw new ParseError('The file is empty.');
  if (bytes.length > MAX_FILE_BYTES)
    throw new ParseError(
      `The file is too large (limit ${MAX_FILE_BYTES / 1024 / 1024} MB).`,
    );
  const { kind, mediaType } = detectKind(fileName, bytes);
  const raw =
    kind === 'pdf'
      ? await withTimeout(readPdf(bytes), 'PDF')
      : kind === 'docx'
        ? await withTimeout(readDocx(bytes), 'Word file')
        : decodeText(bytes);
  const text = normalizeText(raw);
  if (!text)
    throw new ParseError(
      kind === 'pdf'
        ? 'No text was found. This may be a scanned PDF (only pictures). Run it through OCR first, or ask Image Studio to read it.'
        : 'No readable text was found in this file.',
    );
  if (text.length > MAX_TEXT_CHARS)
    throw new ParseError(
      'This file contains too much text. Split it into smaller files.',
    );
  return { text, mediaType, kind };
}

/** "refund-policy_v2.pdf" becomes "Refund policy v2". */
export function titleFromFileName(fileName: string): string {
  const base = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Untitled';
}
