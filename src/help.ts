import { functionHelp } from './functions';
import { instructionHelp, type Help } from './instructions';
import { parseNumber, type Word } from './words';

const registers: [name: string, parts: string[], use: string][] = [
  [
    'eax',
    ['ax', 'ah', 'al'],
    'Functions return their result in it, and `mul` and `div` always use it. C functions can change it.',
  ],
  ['ebx', ['bx', 'bh', 'bl'], 'It has no special use. C functions do not change it.'],
  [
    'ecx',
    ['cx', 'ch', 'cl'],
    '`loop` and `rep` count in it, and shifts take their count from CL. C functions can change it.',
  ],
  [
    'edx',
    ['dx', 'dh', 'dl'],
    'It has the upper half in `mul` and `div`, together with EAX. C functions can change it.',
  ],
  [
    'esi',
    ['si'],
    '`lods`, `movs` and `cmps` read from the address in it. C functions do not change it.',
  ],
  ['edi', ['di'], '`stos`, `movs` and `scas` use the address in it. C functions do not change it.'],
  [
    'ebp',
    ['bp'],
    'Functions often use it to find their arguments and local variables. C functions do not change it.',
  ],
  [
    'esp',
    ['sp'],
    'It has the address of the top of the stack. `push`, `pop`, `call` and `ret` change it.',
  ],
];

const registerHelp = registers.flatMap(([name, [word, ...bytes], use]): [string, Help][] => {
  const whole = name.toUpperCase();
  return [
    [name, { text: `A register with 32 bits. ${use}` }],
    [word, { text: `The lower 16 bits of ${whole}. The upper 16 bits stay the same.` }],
    ...bytes.map((byte): [string, Help] => [
      byte,
      {
        text: `${byte.endsWith('h') ? 'Bits 8 to 15' : 'Bits 0 to 7'} of ${whole}. The other bits stay the same.`,
      },
    ]),
  ];
});

const sizes: [name: string, letter: string, bytes: number, text: string][] = [
  ['byte', 'b', 1, '0 to 255, or -128 to 127 with sign.'],
  ['word', 'w', 2, '0 to 65,535, or -32,768 to 32,767 with sign.'],
  ['dword', 'd', 4, '0 to 4,294,967,295, or -2,147,483,648 to 2,147,483,647 with sign.'],
  ['qword', 'q', 8, 'Also the size of a `double` in C.'],
  ['tword', 't', 10, 'The size of a register of the FPU.'],
];

const sizeHelp = sizes.flatMap(([name, letter, bytes, text]): [string, Help][] => {
  const count = bytes === 1 ? '1 byte' : `${bytes} bytes`;
  const values = { b: "5, 0FFh, 'text', 0", w: '5, 0FFFFh', d: '5, -1', q: '5, 1.5', t: '1.5' }[
    letter
  ];
  return [
    [name, { text: `A size: ${count}, which is ${bytes * 8} bits. ${text}` }],
    [
      `d${letter}`,
      {
        text: `Puts values in the program. Each takes ${count}.`,
        example: `d${letter} ${values}`,
      },
    ],
    [
      `res${letter}`,
      {
        text: `Keeps room for values, without setting them. Each takes ${count}.`,
        example: `${`res${letter} 10`.padEnd(22)} ; ${bytes * 10} bytes`,
      },
    ],
  ];
});

const directives: [name: string, help: Help][] = [
  [
    'times',
    { text: 'Repeats what comes after it.', example: 'times 5 db 0           ; 5 bytes with 0' },
  ],
  [
    'equ',
    {
      text: 'Gives a name to a number. It takes no room in the program.',
      example: `
message db 'Hello'
length equ $ - message ; 5`,
    },
  ],
  ['$', { text: 'The address of this line. `$ - name` is the number of bytes since `name`.' }],
  ['$$', { text: 'The address where this segment begins.' }],
  ['bits', { text: 'Says for which processor mode NASM makes code.', example: 'bits 32' }],
  ['global', { text: 'Shares a name of this file with the linker and with other files.' }],
  [
    'extern',
    { text: 'Says that a name is in another file or in a .dll file.', example: 'extern printf' },
  ],
  [
    'import',
    {
      text: 'Says which .dll file has a function. A call to it needs brackets.',
      example: `
extern printf
import printf msvcrt.dll`,
    },
  ],
  ...['segment', 'section'].map((name): [string, Help] => [
    name,
    {
      text: 'Begins a part of the program, for example with data or with code.',
      example: `
${name} data use32 class=data
${name} code use32 class=code`,
    },
  ]),
  ['use32', { text: 'This part of the program is 32-bit.' }],
  ['class', { text: 'The kind of this part. The linker puts parts of the same class together.' }],
  [
    'public',
    { text: 'The linker joins this part with the parts of the same name in the other files.' },
  ],
  [
    '%include',
    {
      text: 'Puts the text of another file here. NASM looks for it next to the main file and in the folder of NASM.',
      example: '%include "example.inc"',
    },
  ],
  [
    '%define',
    {
      text: 'Gives a name to a piece of code. NASM puts the code wherever the name is.',
      example: `
%define first [ebp + 8]
mov eax, first`,
    },
  ],
  [
    '%macro',
    {
      text: 'Gives a name to a few lines. The number is how many values it takes, and `%1` is the first one.',
      example: `
%macro add_twice 1
  add eax, %1
  add eax, %1
%endmacro
add_twice 5`,
    },
  ],
  ...(
    [
      ['%if', 'a condition is true'],
      ['%ifdef', 'a name is defined'],
      ['%ifndef', 'a name is not defined yet. Include files use it to be read only once'],
    ] as const
  ).map(([name, condition]): [string, Help] => [
    name,
    { text: `NASM uses the lines up to \`%endif\` only if ${condition}.` },
  ]),
  ['%else', { text: 'NASM uses the lines after it when the condition of the `%if` is false.' }],
  ['%endif', { text: 'Ends an `%if`.' }],
];

const all = new Map([
  ...instructionHelp,
  ...registerHelp,
  ...sizeHelp,
  ...directives,
  // Only these are case-sensitive.
  ...functionHelp,
]);

export function helpNames(): string[] {
  return [...all.keys()];
}

/** The help for a word, as Markdown. Returns undefined if there is nothing to say. */
export function helpFor({ kind, text }: Word): string | undefined {
  if (kind === 'number') {
    const value = parseNumber(text);
    return value === undefined ? undefined : table(text, describe(value));
  }
  if (kind === 'text') {
    const bytes = Buffer.from(text.slice(1, -1), 'latin1');
    // NASM puts the first character in the lowest byte.
    const hex = bytes.reverse().toString('hex');
    return bytes.length > 0 && bytes.length <= 4 && !text.startsWith('`') && isPlain(text)
      ? table(text, describe(BigInt(`0x${hex}`)).slice(0, 2))
      : undefined;
  }
  const name = functionHelp.has(text) ? text : text.toLowerCase();
  const help = all.get(name);
  if (!help) {
    return undefined;
  }
  const example = help.example && `\`\`\`nasm\n${help.example.trim()}\n\`\`\``;
  const flags = help.flags && `**Flags:** ${help.flags}`;
  return [`**${name}**: ${help.text}`, example, flags].filter((part) => part).join('\n\n');
}

function isPlain(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

function table(text: string, rows: [string, string][]): string {
  const lines = rows.map(([name, value]) => `| ${name} | ${value} |`);
  return [`**${text}**`, '', '| | |', '|-|-|', ...lines].join('\n');
}

/** A number in the forms that can be useful. */
function describe(value: bigint): [string, string][] {
  const fields = [
    ['Byte', 8],
    ['Word', 16],
    ['Dword', 32],
  ] as const;
  if (value < 0n) {
    const stored = fields
      .filter(([, bits]) => value >= -(1n << BigInt(bits - 1)))
      .map(([name, bits]): [string, string] => [name, toHex(BigInt.asUintN(bits, value))]);
    return [['Decimal', String(value)], ...stored];
  }
  const rows: [string, string][] = [
    ['Decimal', String(value)],
    ['Hex', toHex(value)],
    ['Binary', `${group(value.toString(2))}b`],
  ];
  // A number is negative as a byte, a word or a dword if it uses the highest bit of it.
  const signed = fields.find(([, bits]) => value >> BigInt(bits - 1) === 1n);
  if (signed) {
    rows.push([`${signed[0]} with sign`, String(BigInt.asIntN(signed[1], value))]);
  }
  if (value > 32n && value < 127n) {
    rows.push(['Character', `'${String.fromCharCode(Number(value))}'`.replace('|', '\\|')]);
  }
  return rows;
}

function toHex(value: bigint): string {
  const digits = value.toString(16).toUpperCase();
  return `${/^[A-F]/.test(digits) ? '0' : ''}${digits}h`;
}

/** Puts an underscore after every 4 digits, which NASM allows too. */
function group(digits: string): string {
  return digits.replace(/\B(?=(\d{4})+$)/g, '_');
}
