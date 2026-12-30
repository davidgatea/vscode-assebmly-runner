import type { Help } from './instructions';

/** What a function does, what to push for it, and what it leaves in EAX. */
type Call = [name: string, text: string, pushes: string[], result?: string];

const calls: Call[] = [
  [
    'printf',
    'Writes text to the console. In the format, `%d` is a number with sign, `%u` a number without sign, `%x` a number in hex, `%c` a character and `%s` a text.',
    ['[value] ; for %d', 'format'],
  ],
  [
    'scanf',
    'Reads values from the console. It needs the address of the variable, so there are no brackets.',
    ['value ; the address', 'format ; for example "%d", 0'],
    'how many values it read',
  ],
  ['puts', 'Writes a text and a new line to the console.', ['text']],
  ['putchar', 'Writes one character to the console.', ["'a'"]],
  ['getchar', 'Reads one character from the console.', [], 'the character, or -1 at the end'],
  [
    'gets',
    'Reads a line from the console. It does not check if the line fits, so keep enough room.',
    ['text'],
    'the address of the text, or 0 at the end',
  ],
  [
    'sprintf',
    'Like `printf`, but it writes to a text in memory.',
    ['[value] ; for %d', 'format', 'text ; where to write'],
    'how many characters it wrote',
  ],
  [
    'sscanf',
    'Like `scanf`, but it reads from a text in memory.',
    ['value ; the address', 'format', 'text ; where to read'],
    'how many values it read',
  ],
  [
    'fopen',
    'Opens a file. The mode is "r" to read, "w" to write a new file or "a" to write at the end.',
    ['mode', 'name'],
    'the file, or 0 if it did not open',
  ],
  ['fclose', 'Closes a file.', ['[file]']],
  [
    'fprintf',
    'Like `printf`, but it writes to a file.',
    ['[value] ; for %d', 'format', '[file]'],
    'how many characters it wrote',
  ],
  [
    'fscanf',
    'Like `scanf`, but it reads from a file.',
    ['value ; the address', 'format', '[file]'],
    'how many values it read, or -1 at the end',
  ],
  [
    'fread',
    'Reads bytes from a file.',
    ['[file]', 'size ; how many', '1', 'text ; where to put them'],
    'how many it read',
  ],
  [
    'fwrite',
    'Writes bytes to a file.',
    ['[file]', 'size ; how many', '1', 'text ; where they are'],
    'how many it wrote',
  ],
  [
    'fgets',
    'Reads a line from a file, with the new line at its end.',
    ['[file]', 'size ; the room for it', 'text'],
    'the address of the text, or 0 at the end',
  ],
  ['fputs', 'Writes a text to a file.', ['[file]', 'text']],
  ['strlen', 'Counts the characters of a text, without the 0 at its end.', ['text'], 'the length'],
  [
    'strcmp',
    'Compares two texts.',
    ['other', 'text'],
    '0 if they are the same, less than 0 if `text` comes first',
  ],
  ['strcpy', 'Copies a text, with the 0 at its end.', ['text ; from', 'other ; to']],
  ['strcat', 'Adds a text to the end of another one.', ['text ; what to add', 'other ; to']],
  ['atoi', 'Reads the number at the start of a text.', ['text'], 'the number'],
  ['memcpy', 'Copies bytes.', ['size ; how many', 'text ; from', 'other ; to']],
  ['memset', 'Fills memory with one byte.', ['size ; how many', '0 ; the byte', 'text ; where']],
  ['malloc', 'Reserves memory.', ['size ; how many bytes'], 'its address, or 0'],
  ['free', 'Gives back the memory from `malloc`.', ['[address]']],
  ['rand', 'Makes a random number.', [], 'a number from 0 to 32,767'],
  ['srand', 'Sets where the numbers of `rand` start. Usually it gets the time.', ['[value]']],
  ['time', 'Reads the clock.', ['0'], 'the seconds since 1970'],
  ['system', 'Runs a command, such as "pause".', ['text']],
];

/** How to call the most used functions of msvcrt.dll. The caller takes the values off the stack. */
export const functionHelp = new Map<string, Help>([
  [
    'exit',
    {
      text: 'Ends the program. The number is the exit code, and 0 means that all went well.',
      example: 'push dword 0\ncall [exit]',
    },
  ],
  ...calls.map(([name, text, pushes, result]): [string, Help] => {
    const lines = pushes.map((push) => {
      const [value, comment] = push.split(' ; ');
      return comment ? `${`push dword ${value}`.padEnd(22)} ; ${comment}` : `push dword ${value}`;
    });
    lines.push(`call [${name}]`);
    if (pushes.length > 0) {
      lines.push(`add esp, 4${pushes.length > 1 ? ` * ${pushes.length}` : ''}`);
    }
    const end = result ? ` EAX is ${result}.` : '';
    return [name, { text: text + end, example: lines.join('\n') }];
  }),
]);
