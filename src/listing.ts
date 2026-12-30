import { declared, type Source } from './modules';
import { withoutComment } from './words';

/** The code that one line makes, at its address in the running program. */
export interface CodeLine {
  /** Empty if it is not clear which file it is. */
  file: string;
  /** Counted from 1. */
  line: number;
  /** Without the comment. */
  text: string;
  /** The machine code as NASM writes it. Addresses are in brackets, such as `F735[02000000]`. */
  bytes: string;
  start: number;
  end: number;
}

/** One line of a listing, with the address inside its own segment. */
interface Row extends CodeLine {
  segment: string;
}

const isSegment = /^(\[?)\s*(?:segment|section)\s+([^\s\]]+)/i;
const isInclude = /^%include\s+(["'`])(.+)\1/i;

/**
 * Finds the address of every line of a program. NASM's listing has the address of a line inside its
 * file, and ALINK's map has the addresses of the global names. Together they say where each file is.
 * A file is left out if that is not clear. `include` gives the path of an include file, if it is there.
 */
export function codeLines(
  parts: (Source & { listing: string })[],
  map: string,
  include: (path: string) => string,
): CodeLine[] {
  const segments = new Map<string, number[]>();
  for (const [, name, at] of map.matchAll(/^SEGMENT (\S+) .*\r?\n\s+at ([0-9A-F]+)/gm)) {
    // ALINK leaves the first page of the program for its header.
    segments.set(name, [...(segments.get(name) ?? []), parseInt(at, 16) + 0x1000]);
  }
  const publics = [...map.matchAll(/^(\S+) at (\S+):([0-9A-F]+)\r?$/gm)];

  return parts.flatMap((part) => {
    if (/^ *\d+ +\[\s*list\s*-/im.test(part.listing)) {
      // Lines are missing in the listing.
      return [];
    }
    const { rows, labels, code } = readListing(part, segments, include);
    const shared = [part, { code }].flatMap((source) => declared('global', source));
    /** Where the segments of this file begin. */
    const starts = new Map<string, number>();
    for (const [, name, segment, offset] of publics) {
      const label = labels.get(name);
      const places = segments.get(segment) ?? [];
      if (label?.segment === segment && shared.includes(name) && places.length === 1) {
        starts.set(segment, places[0] + parseInt(offset, 16) - label.offset);
      }
    }
    return rows.flatMap(({ segment, ...row }) => {
      const at = starts.get(segment);
      return at === undefined ? [] : [{ ...row, start: row.start + at, end: row.end + at }];
    });
  });
}

/** The line that has the code at this address. */
export function findLine(lines: CodeLine[], address: number): CodeLine | undefined {
  return lines.find(({ start, end }) => start <= address && address < end);
}

/**
 * Whether the .exe file has the code of the lines at their addresses. If it does not, the addresses
 * are wrong, and a wrong line helps less than none.
 */
export function isSameCode(lines: CodeLine[], exe: Buffer): boolean {
  const header = exe.length > 0x40 ? exe.readUInt32LE(0x3c) : exe.length;
  if (header + 24 > exe.length) {
    return false;
  }
  const count = exe.readUInt16LE(header + 6);
  const table = header + 24 + exe.readUInt16LE(header + 20);
  const sections = Array.from({ length: count }, (_, i) => exe.subarray(table + i * 40)).map(
    (section) => ({
      address: section.readUInt32LE(12),
      size: section.readUInt32LE(16),
      place: section.readUInt32LE(20),
    }),
  );
  return lines.every(({ start, bytes }) => {
    // Windows changes the addresses, which are in brackets.
    const [plain] = /^[0-9A-F]*/.exec(bytes) ?? [''];
    const section = sections.find(
      ({ address, size }) => address <= start && start + plain.length / 2 <= address + size,
    );
    const at = section ? section.place + start - section.address : 0;
    return (
      !plain || (section && exe.toString('hex', at, at + plain.length / 2) === plain.toLowerCase())
    );
  });
}

interface Level {
  file: string;
  line: number;
  text: string;
  /** The lines since the last `%rep`, by their text. NASM lists them with the line of `%endrep`. */
  repeated: Map<string, number>;
}

function readListing(
  { file, listing }: { file: string; listing: string },
  segments: { has: (name: string) => boolean },
  include: (path: string) => string,
) {
  const rows: Row[] = [];
  /** The last row of every segment. */
  const last = new Map<string, Row>();
  const labels = new Map<string, { segment: string; offset: number }>();
  /** The names in every segment that wait for the address of the code below them. */
  const waiting = new Map<string, string[]>();
  /** A file without a segment line has this one. */
  let segment = '__NASMDEFSEG';
  /** The segment that `__SECT__` goes back to. */
  let main = segment;
  let isMacro = false;
  /** The last line on each level. Macros and include files go a level down. */
  const levels: Level[] = [];
  let all = '';

  for (const row of listing.split(/\r?\n/)) {
    const match = /^ *(\d+) (?:([0-9A-F]{8}) (<res [0-9A-F]+>|\S*))?\s*(?:<(\d+)> ?)?(.*)$/.exec(
      row,
    );
    // A warning is between the lines of the code.
    if (!match || /^ *\d+ +\*{9}/.test(row)) {
      continue;
    }
    const [, number, offset, code, level = '0', source] = match;
    const text = withoutComment(source).trim();
    // The lines of a macro only count where it is used.
    if (/^%(end|i|r|ir)?macro\b/i.test(text)) {
      isMacro = !/^%end/i.test(text);
    }
    if (isMacro) {
      continue;
    }
    const here = findPlace(text, Number(number), levels[Number(level) - 1], file, include);
    const before = levels[Number(level)];
    const repeated = /^%rep\b/i.test(text)
      ? new Map<string, number>()
      : (before?.repeated ?? new Map<string, number>());
    if (!repeated.has(text)) {
      repeated.set(text, here.line);
    }
    levels[Number(level)] = { ...here, text, repeated };
    all += `${text}\n`;

    const [, bracket, name] = isSegment.exec(text) ?? [];
    if (/^(struc|\[?\s*absolute)\b/i.test(text)) {
      // What comes next has a place in a structure, not in the program.
      segment = '';
    }
    const next = /^(__SECT__|endstruc)$/i.test(text) ? main : name?.replace(/^\./, '');
    // The listing also has the lines that an %if leaves out. The map does not have their segments.
    if (next && segments.has(next)) {
      segment = next;
      main = bracket ? main : next;
    }
    // It can be a label. The linker says later which names are.
    const names = [...(waiting.get(segment) ?? []), ...(/^[\w.$@?~#]+/.exec(text) ?? [])];
    waiting.set(segment, names);
    if (offset && segment) {
      const start = parseInt(offset, 16);
      const above = last.get(segment);
      if (above) {
        above.end = start;
      }
      const end = start + sizeOf(code);
      const added = { ...here, text, bytes: code, segment, start, end };
      rows.push(added);
      last.set(segment, added);
      names.forEach((found) => labels.set(found, { segment, offset: start }));
      waiting.delete(segment);
    }
  }
  return { rows, labels, code: all };
}

/** The file and the line of a row. `above` is the line that it comes from, on the level above. */
function findPlace(
  text: string,
  line: number,
  above: Level | undefined,
  file: string,
  include: (path: string) => string,
): { file: string; line: number } {
  if (!above) {
    return { file, line };
  }
  if (/^%include\b/i.test(above.text)) {
    const path = isInclude.exec(above.text)?.[2];
    return { file: path ? include(path) : '', line };
  }
  const isRepeated = /^%endrep\b/i.test(above.text);
  return { file: above.file, line: (isRepeated && above.repeated.get(text)) || above.line };
}

/** How many bytes a line takes, from its code, such as `F735[02000000]` or `<res 00000002>`. */
function sizeOf(code: string): number {
  const reserved = /^<res ([0-9A-F]+)>/.exec(code);
  return reserved ? parseInt(reserved[1], 16) : code.replace(/[^0-9A-F]/g, '').length / 2;
}
