// SPDX-License-Identifier: Apache-2.0
// XISF header reader (docs/design/request-responses.md §6). A monolithic XISF file starts with the signature
// `XISF0100`, the XML header's length (uint32, little-endian) and 4 reserved bytes, then the XML header. The header
// (≤ 1 MiB) is read with a minimal tag and attribute scanner, not a DOM parser: no DTDs, no entity definitions, no
// external anything (a `<!DOCTYPE` or `<!ENTITY` is refused). Never throws on bad bytes; location and observer
// values are only noted as present.
import {
  cleanCount, cleanNumber, cleanString, compact, LOCATION_KEYWORDS, OBSERVER_KEYWORDS, parseCardValue,
  propertiesFromKeywords, readError, type CardValue, type HeaderPresence, type HeaderProperties, type ReadError,
} from './header.ts';
import type { RangeReader } from './fits.ts';

export const XISF_SIGNATURE = 'XISF0100';
/** Signature, header length and reserved bytes. */
export const XISF_PREAMBLE = 16;
export const XISF_MAX_HEADER_BYTES = 1024 * 1024;

export type XisfInspection =
  | ({ ok: true; format: 'xisf'; images: number; properties: HeaderProperties } & HeaderPresence)
  | ReadError;

/** Inspects an XISF file through ranged reads (the preamble, then the header). */
export async function inspectXisf(read: RangeReader, fileSize: number): Promise<XisfInspection> {
  if (!Number.isSafeInteger(fileSize) || fileSize < 0) return readError('bad-size', 'The file size is not valid.');
  const head = await read(0, Math.min(XISF_PREAMBLE, fileSize));
  const length = headerLength(head);
  if (typeof length !== 'number') return length;
  const all = new Uint8Array(XISF_PREAMBLE + length);
  all.set(head.subarray(0, XISF_PREAMBLE));
  const rest = await read(XISF_PREAMBLE, Math.min(length, Math.max(0, fileSize - XISF_PREAMBLE)));
  if (rest.length < length) return truncated();
  all.set(rest.subarray(0, length), XISF_PREAMBLE);
  return parseXisf(all);
}

/** Parses an XISF header from the start of a file held in memory. */
export function parseXisf(bytes: Uint8Array): XisfInspection {
  const length = headerLength(bytes);
  if (typeof length !== 'number') return length;
  if (bytes.length < XISF_PREAMBLE + length) return truncated();
  const xml = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(XISF_PREAMBLE, XISF_PREAMBLE + length));

  const keywords = new Map<string, CardValue>();
  const props = new Map<string, string>();
  let hasLocation = false;
  let hasObserver = false;
  let images = 0;
  let imageType: string | undefined;
  let geometry: string | undefined;
  let sawRoot = false;

  const scan = scanTags(xml, (name, attrs, text) => {
    if (name === 'xisf') sawRoot = true;
    if (name === 'Image') {
      images++;
      if (images === 1) { geometry = attrs.get('geometry'); imageType = attrs.get('imageType'); }
    } else if (name === 'FITSKeyword') {
      const keyword = (attrs.get('name') ?? '').trim().toUpperCase();
      const raw = attrs.get('value') ?? '';
      const value = parseCardValue(raw);
      const present = value !== undefined && value !== null && value !== '';
      if (LOCATION_KEYWORDS.has(keyword)) { hasLocation ||= present; return; }
      if (OBSERVER_KEYWORDS.has(keyword)) { hasObserver ||= present; return; }
      if (keyword && value !== undefined && !keywords.has(keyword)) keywords.set(keyword, value);
    } else if (name === 'Property') {
      const id = attrs.get('id') ?? '';
      const value = attrs.get('value') ?? text();
      const present = value.trim() !== '';
      if (id.startsWith('Observation:Location:')) { hasLocation ||= present; return; }
      if (id.startsWith('Observation:Observer:')) { hasObserver ||= present; return; }
      if (PROPERTY_IDS.has(id) && !props.has(id)) props.set(id, value.slice(0, 200));
    }
  });
  if (scan) return scan;
  if (!sawRoot) return readError('not-xisf', 'The XISF header has no <xisf> element.');

  const properties = propertiesFromKeywords((k) => keywords.get(k));
  const num = (id: string) => { const v = props.get(id); return v === undefined ? undefined : cleanNumber(Number(v.trim())); };
  const str = (id: string) => { const v = props.get(id); return v === undefined ? undefined : cleanString(v); };
  properties.dateObs ??= str('Observation:Time:Start');
  const exposure = num('Instrument:ExposureTime');
  if (exposure !== undefined && exposure >= 0) properties.exposureS ??= exposure;
  properties.filter ??= str('Instrument:Filter:Name');
  properties.ccdTempC ??= num('Instrument:Sensor:Temperature');
  properties.xBinning ??= cleanCount(num('Instrument:Sensor:XBinning'), 64);
  properties.yBinning ??= cleanCount(num('Instrument:Sensor:YBinning'), 64);
  properties.object ??= str('Observation:Object:Name');
  properties.imageType ??= imageType === undefined ? undefined : cleanString(imageType);
  const dims = (geometry ?? '').split(':').map((d) => cleanCount(Number(d)));
  if (dims.length >= 2) { properties.width = dims[0]; properties.height = dims[1]; }
  if (dims.length >= 3) properties.planes = dims[dims.length - 1];
  return { ok: true, format: 'xisf', images, properties: compact(properties), hasLocation, hasObserver };
}

const PROPERTY_IDS = new Set([
  'Observation:Time:Start', 'Instrument:ExposureTime', 'Instrument:Filter:Name', 'Instrument:Sensor:Temperature',
  'Instrument:Sensor:XBinning', 'Instrument:Sensor:YBinning', 'Observation:Object:Name',
]);

const truncated = () => readError('truncated', 'The XISF header is shorter than it says.');

/** The header length from the preamble, or an error. */
function headerLength(bytes: Uint8Array): number | ReadError {
  if (bytes.length < XISF_PREAMBLE) return readError(bytes.length < 8 ? 'not-xisf' : 'truncated', 'This file is too short to be XISF.');
  for (let i = 0; i < 8; i++) if (bytes[i] !== XISF_SIGNATURE.charCodeAt(i)) return readError('not-xisf', 'This file does not start with an XISF signature.');
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8, true);
  if (length === 0) return readError('not-xisf', 'The XISF header is empty.');
  if (length > XISF_MAX_HEADER_BYTES) return readError('header-too-large', 'The XISF header is larger than 1 MB.');
  return length;
}

type OnTag = (name: string, attrs: Map<string, string>, text: () => string) => void;

/**
 * Walks the start tags of `xml`, calling `onTag` with each element's name and decoded attributes; `text()` returns
 * the character data up to the next tag. Comments, processing instructions and CDATA are skipped; DTDs refused.
 * Linear in the input; returns an error for malformed markup instead of throwing.
 */
function scanTags(xml: string, onTag: OnTag): ReadError | undefined {
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (xml.startsWith('<!--', lt)) { i = skipPast(xml, lt + 4, '-->'); continue; }
    if (xml.startsWith('<![CDATA[', lt)) { i = skipPast(xml, lt + 9, ']]>'); continue; }
    if (xml.startsWith('<?', lt)) { i = skipPast(xml, lt + 2, '?>'); continue; }
    if (xml.startsWith('<!', lt)) return readError('doctype', 'The XISF header declares a DTD or entities, which are not accepted.');
    if (xml.startsWith('</', lt)) { i = skipPast(xml, lt + 2, '>'); continue; }
    const tag = /^<([A-Za-z_][\w:.-]*)/.exec(xml.slice(lt, lt + 256));
    if (!tag) return malformed();
    const name = tag[1]!;
    const attrs = new Map<string, string>();
    let j = lt + tag[0].length;
    for (;;) {
      while (j < xml.length && /\s/.test(xml[j]!)) j++;
      if (j >= xml.length) return malformed();
      if (xml[j] === '>') { j++; break; }
      if (xml.startsWith('/>', j)) { j += 2; break; }
      const attr = /^([A-Za-z_][\w:.-]*)\s*=\s*(["'])/.exec(xml.slice(j, j + 256));
      if (!attr) return malformed();
      const quote = attr[2]!;
      const start = j + attr[0].length;
      const end = xml.indexOf(quote, start);
      if (end < 0) return malformed();
      const raw = xml.slice(start, end);
      if (raw.includes('<')) return malformed();
      if (!attrs.has(attr[1]!)) attrs.set(attr[1]!, decodeEntities(raw));
      j = end + 1;
    }
    const textStart = j;
    onTag(name, attrs, () => {
      const next = xml.indexOf('<', textStart);
      return decodeEntities(xml.slice(textStart, next < 0 ? xml.length : next));
    });
    i = j;
  }
  return undefined;
}

const malformed = () => readError('malformed', 'The XISF header is not well-formed.');

const skipPast = (s: string, from: number, end: string) => {
  const k = s.indexOf(end, from);
  return k < 0 ? s.length : k + end.length;
};

const NAMED: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

/** The five predefined entities and character references; anything else is left as written (never expanded). */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9A-Fa-f]{1,6}|#\d{1,7}|[A-Za-z]+);/g, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref] ?? whole;
  });
}
