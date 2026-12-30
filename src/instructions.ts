/** What a word means, for the box that VS Code shows when the mouse is on it. */
export interface Help {
  text: string;
  /** A few lines of code that show how to use it. */
  example?: string;
  /** What happens to the flags. */
  flags?: string;
}

const none = 'It does not change the flags.';
const all = 'CF, OF, SF, ZF, AF and PF follow the result.';
const logic = 'SF, ZF and PF follow the result. CF and OF become 0.';
const shift =
  'CF is the last bit that went out. SF, ZF and PF follow the result. OF means something only for a shift by 1. A shift by 0 changes no flags.';
const rotate =
  'CF is the last bit that went around. OF means something only for a step of 1. The others stay the same.';
const undefinedFlags = 'They can have any value after it.';
const bit = 'CF is the old value of the bit.';

const instructions: [names: string, help: Help][] = [
  // Copying
  [
    'mov',
    {
      text: 'Copies a value. Only one of the two can be in memory.',
      example: `
mov eax, ebx           ; EAX = EBX
mov eax, [value]       ; the value in memory
mov eax, value         ; its address
mov dword [value], 5   ; here NASM needs the size`,
      flags: none,
    },
  ],
  [
    'movzx',
    {
      text: 'Copies a smaller value without sign: the new upper bits are 0.',
      example: `
movzx eax, bl          ; 0FFh stays 255
movzx eax, word [value]`,
      flags: none,
    },
  ],
  [
    'movsx',
    {
      text: 'Copies a smaller value with its sign: the new upper bits are the same as the sign bit.',
      example: `
movsx eax, bl          ; 0FFh is -1, and stays -1
movsx eax, word [value]`,
      flags: none,
    },
  ],
  ['xchg', { text: 'Swaps two values.', example: 'xchg eax, ebx', flags: none }],
  [
    'lea',
    {
      text: 'Calculates an address, but does not read the memory there. It is also a quick way to add and multiply.',
      example: `
lea eax, [value + 4]       ; the address, not the value
lea eax, [ebx + ebx * 4]   ; EAX = EBX * 5`,
      flags: none,
    },
  ],
  [
    'push',
    {
      text: 'Puts a value on the stack: ESP goes down by 4, and the value is written there. For a word, ESP goes down by 2.',
      example: `
push eax
push dword [value]     ; the value in memory
push dword value       ; its address`,
      flags: none,
    },
  ],
  [
    'pop',
    {
      text: 'Takes the last value off the stack: it is copied, and then ESP goes up by 4. For a word, ESP goes up by 2.',
      example: `
pop eax
pop dword [value]`,
      flags: none,
    },
  ],
  [
    'pushad pusha',
    {
      text: 'Puts EAX, ECX, EDX, EBX, ESP, EBP, ESI and EDI on the stack. `popad` takes them back.',
      example: `
pushad
; code that changes the registers
popad`,
      flags: none,
    },
  ],
  [
    'popad popa',
    {
      text: 'Takes back the registers that `pushad` put on the stack, except ESP.',
      flags: none,
    },
  ],
  ['pushfd pushf', { text: 'Puts the flags on the stack. `popfd` takes them back.', flags: none }],
  [
    'popfd popf',
    {
      text: 'Takes the flags from the stack.',
      flags: 'All of them get the values from the stack.',
    },
  ],
  [
    'cbw',
    {
      text: 'Extends AL to AX with its sign: AH becomes 0 or 0FFh. Use it before `idiv` with a byte.',
      flags: none,
    },
  ],
  ['cwde', { text: 'Extends AX to EAX with its sign.', flags: none }],
  [
    'cwd',
    {
      text: 'Extends AX to DX:AX with its sign: DX becomes 0 or 0FFFFh. Use it before `idiv` with a word.',
      flags: none,
    },
  ],
  [
    'cdq',
    {
      text: 'Extends EAX to EDX:EAX with its sign: EDX becomes 0 or 0FFFFFFFFh. Use it before `idiv` with a dword.',
      example: `
mov eax, [value]
cdq
idiv ebx`,
      flags: none,
    },
  ],
  [
    'bswap',
    {
      text: 'Turns the order of the 4 bytes around.',
      example: 'bswap eax              ; 12345678h becomes 78563412h',
      flags: none,
    },
  ],
  [
    'xlatb xlat',
    {
      text: 'Reads a byte from a table: AL = the byte at [EBX + AL].',
      example: `
mov ebx, value         ; the address of the table
mov al, 5              ; which byte of it
xlatb`,
      flags: none,
    },
  ],
  ['lahf', { text: 'Copies SF, ZF, AF, PF and CF to AH.', flags: none }],
  ['sahf', { text: 'Copies AH to SF, ZF, AF, PF and CF.', flags: 'OF stays the same.' }],

  // Arithmetic
  [
    'add',
    {
      text: 'Adds the second value to the first.',
      example: 'add eax, ebx           ; EAX = EAX + EBX',
      flags: `${all} CF = 1 if it does not fit without sign, OF = 1 if it does not fit with sign.`,
    },
  ],
  [
    'adc',
    {
      text: 'Adds the second value and CF to the first. It continues an `add` with the upper half of a long number.',
      example: `
add eax, ebx
adc edx, ecx           ; EDX:EAX = EDX:EAX + ECX:EBX`,
      flags: all,
    },
  ],
  [
    'sub',
    {
      text: 'Subtracts the second value from the first.',
      example: 'sub eax, ebx           ; EAX = EAX - EBX',
      flags: `${all} CF = 1 if the first value is less, without sign.`,
    },
  ],
  [
    'sbb',
    {
      text: 'Subtracts the second value and CF from the first. It continues a `sub` with the upper half of a long number.',
      example: `
sub eax, ebx
sbb edx, ecx           ; EDX:EAX = EDX:EAX - ECX:EBX`,
      flags: all,
    },
  ],
  [
    'inc',
    {
      text: 'Adds 1.',
      example: `
inc eax
inc dword [value]`,
      flags: 'OF, SF, ZF, AF and PF follow the result. CF stays the same.',
    },
  ],
  [
    'dec',
    {
      text: 'Subtracts 1.',
      example: `
dec eax
dec dword [value]`,
      flags: 'OF, SF, ZF, AF and PF follow the result. CF stays the same.',
    },
  ],
  [
    'neg',
    {
      text: 'Changes the sign of a value.',
      example: 'neg eax                ; EAX = -EAX',
      flags: `${all} CF = 0 only if the value was 0.`,
    },
  ],
  [
    'mul',
    {
      text: 'Multiplies without sign. The result is twice as long as the values.',
      example: `
mul ebx                ; EDX:EAX = EAX * EBX
mul bx                 ; DX:AX = AX * BX
mul bl                 ; AX = AL * BL`,
      flags:
        'CF and OF are 1 if the upper half of the result is not 0. The others can have any value.',
    },
  ],
  [
    'imul',
    {
      text: 'Multiplies with sign.',
      example: `
imul ebx               ; EDX:EAX = EAX * EBX
imul bx                ; DX:AX = AX * BX
imul bl                ; AX = AL * BL
imul eax, ebx          ; EAX = EAX * EBX
imul eax, ebx, 10      ; EAX = EBX * 10`,
      flags:
        'CF and OF are 1 if the result needs the upper half, or does not fit in the register. The others can have any value.',
    },
  ],
  [
    'div',
    {
      text: 'Divides without sign. The program crashes if the divisor is 0, or if the result does not fit. So set the upper half first.',
      example: `
mov edx, 0
div ebx                ; EAX = EDX:EAX / EBX, EDX = the remainder
div bx                 ; AX = DX:AX / BX, DX = the remainder
div bl                 ; AL = AX / BL, AH = the remainder`,
      flags: undefinedFlags,
    },
  ],
  [
    'idiv',
    {
      text: 'Divides with sign. The program crashes if the divisor is 0, or if the result does not fit. So extend the sign first. The remainder has the sign of the number that is divided.',
      example: `
cdq
idiv ebx               ; EAX = EDX:EAX / EBX, EDX = the remainder
cwd
idiv bx                ; AX = DX:AX / BX, DX = the remainder
cbw
idiv bl                ; AL = AX / BL, AH = the remainder`,
      flags: undefinedFlags,
    },
  ],
  [
    'cmp',
    {
      text: 'Compares two values. It subtracts them, but keeps only the flags. A conditional jump comes after it.',
      example: `
cmp eax, ebx
jg .greater            ; EAX > EBX, with sign
ja .greater            ; EAX > EBX, without sign
.greater:`,
      flags: 'The same as after `sub`.',
    },
  ],

  // Bits
  [
    'and',
    {
      text: 'A bit of the result is 1 if both bits are 1. Use it to set bits to 0.',
      example: 'and eax, 0Fh           ; keeps only the lowest 4 bits',
      flags: logic,
    },
  ],
  [
    'or',
    {
      text: 'A bit of the result is 1 if at least one of the bits is 1. Use it to set bits to 1.',
      example: 'or eax, 1              ; sets the lowest bit',
      flags: logic,
    },
  ],
  [
    'xor',
    {
      text: 'A bit of the result is 1 if the two bits are different. Use it to turn bits around.',
      example: `
xor eax, 1             ; turns the lowest bit around
xor eax, eax           ; EAX = 0`,
      flags: logic,
    },
  ],
  ['not', { text: 'Turns all bits around.', example: 'not eax', flags: none }],
  [
    'test',
    {
      text: 'Like `and`, but it keeps only the flags.',
      example: `
test eax, eax
jz .zero               ; EAX is 0
test eax, 1
jnz .odd               ; the lowest bit is 1
.zero:
.odd:`,
      flags: logic,
    },
  ],
  [
    'shl sal',
    {
      text: 'Moves the bits to the left and fills with 0. Every step multiplies by 2.',
      example: `
shl eax, 3             ; EAX = EAX * 8
shl eax, cl            ; only CL can have the count`,
      flags: shift,
    },
  ],
  [
    'shr',
    {
      text: 'Moves the bits to the right and fills with 0. Every step divides by 2, without sign.',
      example: `
shr eax, 3             ; EAX = EAX / 8
shr eax, cl            ; only CL can have the count`,
      flags: shift,
    },
  ],
  [
    'sar',
    {
      text: 'Moves the bits to the right and fills with the sign bit. Every step divides by 2, with sign, and rounds down.',
      example: `
sar eax, 3             ; EAX = EAX / 8
sar eax, cl            ; only CL can have the count`,
      flags: shift,
    },
  ],
  [
    'shld',
    {
      text: 'Moves the bits of the first value to the left and fills with the upper bits of the second.',
      example: 'shld edx, eax, 4',
      flags: shift,
    },
  ],
  [
    'shrd',
    {
      text: 'Moves the bits of the first value to the right and fills with the lower bits of the second.',
      example: 'shrd eax, edx, 4',
      flags: shift,
    },
  ],
  [
    'rol',
    {
      text: 'Moves the bits to the left. The ones that go out come back in on the right.',
      example: 'rol eax, 8             ; 12345678h becomes 34567812h',
      flags: rotate,
    },
  ],
  [
    'ror',
    {
      text: 'Moves the bits to the right. The ones that go out come back in on the left.',
      example: 'ror eax, 8             ; 12345678h becomes 78123456h',
      flags: rotate,
    },
  ],
  [
    'rcl',
    {
      text: 'Moves the bits to the left through CF: CF comes in on the right, and the bit that goes out is the new CF.',
      example: 'rcl eax, 1',
      flags: rotate,
    },
  ],
  [
    'rcr',
    {
      text: 'Moves the bits to the right through CF: CF comes in on the left, and the bit that goes out is the new CF.',
      example: 'rcr eax, 1',
      flags: rotate,
    },
  ],
  ['bt', { text: 'Copies one bit to CF.', example: 'bt eax, 5', flags: bit }],
  ['bts', { text: 'Copies one bit to CF, then sets it to 1.', example: 'bts eax, 5', flags: bit }],
  ['btr', { text: 'Copies one bit to CF, then sets it to 0.', example: 'btr eax, 5', flags: bit }],
  [
    'btc',
    { text: 'Copies one bit to CF, then turns it around.', example: 'btc eax, 5', flags: bit },
  ],
  [
    'bsf',
    {
      text: 'Finds the lowest bit that is 1.',
      example: 'bsf eax, ebx           ; EAX = its place, from 0',
      flags: 'ZF = 1 if there is no such bit. The others can have any value.',
    },
  ],
  [
    'bsr',
    {
      text: 'Finds the highest bit that is 1.',
      example: 'bsr eax, ebx           ; EAX = its place, from 0',
      flags: 'ZF = 1 if there is no such bit. The others can have any value.',
    },
  ],

  // Jumps and functions
  [
    'jmp',
    {
      text: 'Jumps to another line, always.',
      example: `
jmp .end
.end:`,
      flags: none,
    },
  ],
  [
    'call',
    {
      text: 'Calls a function: it puts the address of the next line on the stack and jumps. `ret` comes back.',
      example: `
call function
call [printf]          ; an imported function needs brackets`,
      flags: none,
    },
  ],
  [
    'ret retn',
    {
      text: 'Goes back to the line after the `call`. It takes the address from the top of the stack, so everything that the function pushed must be off first.',
      example: `
ret
ret 8                  ; also takes 8 bytes of arguments off`,
      flags: none,
    },
  ],
  [
    'loop',
    {
      text: 'Subtracts 1 from ECX and jumps if ECX is not 0 yet. If ECX is 0 before the loop, it goes around 4,294,967,296 times.',
      example: `
mov ecx, 10
.next:
  ; runs 10 times
loop .next`,
      flags: none,
    },
  ],
  [
    'loope loopz',
    { text: 'Subtracts 1 from ECX and jumps if ECX is not 0 and ZF = 1.', flags: none },
  ],
  [
    'loopne loopnz',
    { text: 'Subtracts 1 from ECX and jumps if ECX is not 0 and ZF = 0.', flags: none },
  ],
  [
    'jecxz',
    {
      text: 'Jumps if ECX is 0. Use it before a `loop` that can have nothing to do.',
      example: `
jecxz .end
.next:
loop .next
.end:`,
      flags: none,
    },
  ],
  ['jcxz', { text: 'Jumps if CX is 0. For ECX there is `jecxz`.', flags: none }],
  [
    'leave',
    {
      text: 'Ends a function that began with `push ebp` and `mov ebp, esp`: ESP = EBP, and then it pops EBP.',
      example: `
push ebp
mov ebp, esp
sub esp, 8             ; room for local variables
leave
ret`,
      flags: none,
    },
  ],
  [
    'enter',
    {
      text: 'Begins a function with room for local variables. `leave` ends it.',
      example: 'enter 8, 0             ; push ebp, mov ebp, esp and sub esp, 8',
      flags: none,
    },
  ],
  [
    'int',
    {
      text: 'Calls an interrupt. Windows programs call functions instead: `int 21h` is for DOS, and `int 80h` is for Linux.',
    },
  ],
  ['int3', { text: 'Stops the program in the debugger. Without one, the program crashes.' }],
  ['nop', { text: 'Does nothing.', flags: none }],

  // Series of values
  [
    'rep',
    {
      text: 'Repeats the instruction after it ECX times. It works with `movs`, `stos` and `lods`.',
      example: `
mov ecx, 5
rep movsb              ; copies 5 bytes from [ESI] to [EDI]`,
      flags: none,
    },
  ],
  [
    'repe repz',
    {
      text: 'Repeats `cmps` or `scas` while the values are equal, at most ECX times.',
      example: `
mov ecx, 5
repe cmpsb
je .same               ; the 5 bytes are the same
.same:`,
      flags: 'They come from the last comparison.',
    },
  ],
  [
    'repne repnz',
    {
      text: 'Repeats `cmps` or `scas` while the values are different, at most ECX times.',
      example: `
mov al, 0
mov ecx, 100
repne scasb            ; looks for a 0 from [EDI] on`,
      flags: 'They come from the last comparison.',
    },
  ],
  ['clc', { text: 'Sets CF to 0.' }],
  ['stc', { text: 'Sets CF to 1.' }],
  ['cmc', { text: 'Turns CF around.' }],
  [
    'cld',
    {
      text: 'Sets DF to 0: `lods`, `stos`, `movs`, `cmps` and `scas` go forward. DF is 0 when a program starts.',
    },
  ],
  [
    'std',
    {
      text: 'Sets DF to 1: `lods`, `stos`, `movs`, `cmps` and `scas` go backward. Set it back with `cld` before you call a C function.',
    },
  ],

  // Numbers with a point
  ['finit fninit', { text: 'Empties the registers ST0 to ST7 and sets the FPU to its defaults.' }],
  [
    'fld',
    {
      text: 'Puts a number with a point on the FPU stack. It becomes ST0.',
      example: `
fld dword [value]      ; a float
fld qword [value]      ; a double`,
    },
  ],
  [
    'fild',
    {
      text: 'Puts a whole number on the FPU stack. It becomes ST0.',
      example: 'fild dword [value]',
    },
  ],
  ['fst', { text: 'Copies ST0 to memory or to another register.', example: 'fst qword [value]' }],
  [
    'fstp',
    { text: 'Copies ST0 to memory and takes it off the FPU stack.', example: 'fstp qword [value]' },
  ],
  ['fist', { text: 'Rounds ST0 and copies it as a whole number.', example: 'fist dword [value]' }],
  [
    'fistp',
    {
      text: 'Rounds ST0, copies it as a whole number and takes it off the FPU stack.',
      example: 'fistp dword [value]',
    },
  ],
  ...(
    [
      ['fadd', 'Adds', '+'],
      ['fsub', 'Subtracts', '-'],
      ['fmul', 'Multiplies', '*'],
      ['fdiv', 'Divides', '/'],
    ] as const
  ).flatMap(([name, does, sign]): [string, Help][] => [
    [
      name,
      {
        text: `${does} numbers with a point.`,
        example: `
${`${name} qword [value]`.padEnd(22)} ; ST0 = ST0 ${sign} the value
${`${name} st0, st1`.padEnd(22)} ; ST0 = ST0 ${sign} ST1`,
      },
    ],
    [
      `${name}p`,
      {
        text: `${does} numbers with a point and takes ST0 off the FPU stack.`,
        example: `${`${name}p st1, st0`.padEnd(22)} ; ST1 = ST1 ${sign} ST0, and it becomes ST0`,
      },
    ],
  ]),
  ['fsqrt', { text: 'ST0 = the square root of ST0.' }],
  ['fabs', { text: 'Removes the sign of ST0.' }],
  ['fchs', { text: 'Changes the sign of ST0.' }],
  ['fsin', { text: 'ST0 = the sine of ST0, in radians.' }],
  ['fcos', { text: 'ST0 = the cosine of ST0, in radians.' }],
  ['fldz', { text: 'Puts 0 on the FPU stack.' }],
  ['fld1', { text: 'Puts 1 on the FPU stack.' }],
  ['fldpi', { text: 'Puts pi on the FPU stack.' }],
  ['fxch', { text: 'Swaps ST0 with another register.', example: 'fxch st1' }],
  ...['fcomi', 'fcomip'].map((name): [string, Help] => [
    name,
    {
      text: `Compares ST0 with another register${name.endsWith('p') ? ' and takes ST0 off the FPU stack' : ''}. The jumps for numbers without sign come after it.`,
      example: `
${name} st0, st1
ja .greater            ; ST0 > ST1
.greater:`,
      flags: 'ZF, PF and CF show the result.',
    },
  ]),

  // The processor
  [
    'cpuid',
    {
      text: 'Tells what the processor can do. EAX chooses the question, and the answer is in EAX, EBX, ECX and EDX.',
      flags: none,
    },
  ],
  ['rdtsc', { text: 'EDX:EAX = the time counter of the processor.', flags: none }],
];

/** The instructions that go through memory: `lodsb`, `lodsw`, `lodsd` and so on. */
const series = (
  [
    ['b', 'byte', 'AL', 1],
    ['w', 'word', 'AX', 2],
    ['d', 'dword', 'EAX', 4],
  ] as const
).flatMap(([letter, size, register, bytes]): [string, Help][] => {
  const step = (registers: string) =>
    `Then ${registers} by ${bytes}: up if DF = 0, down if DF = 1.`;
  return [
    [
      `lods${letter}`,
      { text: `${register} = the ${size} at [ESI]. ${step('ESI moves')}`, flags: none },
    ],
    [
      `stos${letter}`,
      { text: `The ${size} at [EDI] = ${register}. ${step('EDI moves')}`, flags: none },
    ],
    [
      `movs${letter}`,
      {
        text: `Copies the ${size} at [ESI] to [EDI]. ${step('ESI and EDI move')}`,
        example: `
mov esi, value         ; from
mov edi, other         ; to
mov ecx, 5             ; how many
rep movs${letter}`,
        flags: none,
      },
    ],
    [
      `cmps${letter}`,
      {
        text: `Compares the ${size} at [ESI] with the one at [EDI]. ${step('ESI and EDI move')}`,
        flags: 'The same as after `cmp`, with the value at [ESI] first.',
      },
    ],
    [
      `scas${letter}`,
      {
        text: `Compares ${register} with the ${size} at [EDI]. ${step('EDI moves')}`,
        flags: `The same as after \`cmp\`, with ${register} first.`,
      },
    ],
  ];
});

/** The endings of `jg`, `setg`, `cmovg` and so on, what they mean and which flags they look at. */
const conditions: [names: string, meaning: string, flags: string, sign?: string][] = [
  ['e z', 'the values are equal, or the last result is 0', 'ZF = 1', '='],
  ['ne nz', 'the values are different, or the last result is not 0', 'ZF = 0', '≠'],
  ['g nle', 'the first value is greater, with sign', 'ZF = 0 and SF = OF', '>'],
  ['ge nl', 'the first value is greater or equal, with sign', 'SF = OF', '≥'],
  ['l nge', 'the first value is less, with sign', 'SF ≠ OF', '<'],
  ['le ng', 'the first value is less or equal, with sign', 'ZF = 1 or SF ≠ OF', '≤'],
  ['a nbe', 'the first value is greater, without sign', 'CF = 0 and ZF = 0', '>'],
  ['ae nb', 'the first value is greater or equal, without sign', 'CF = 0', '≥'],
  ['b nae', 'the first value is less, without sign', 'CF = 1', '<'],
  ['be na', 'the first value is less or equal, without sign', 'CF = 1 or ZF = 1', '≤'],
  ['c', 'the last result did not fit, without sign', 'CF = 1'],
  ['nc', 'the last result did fit, without sign', 'CF = 0'],
  ['o', 'the last result did not fit, with sign', 'OF = 1'],
  ['no', 'the last result did fit, with sign', 'OF = 0'],
  ['s', 'the last result is negative', 'SF = 1'],
  ['ns', 'the last result is not negative', 'SF = 0'],
  ['p pe', 'the lowest byte of the last result has an even number of 1 bits', 'PF = 1'],
  ['np po', 'the lowest byte of the last result has an odd number of 1 bits', 'PF = 0'],
];

const conditional = conditions.flatMap(([names, meaning, flags, sign]) =>
  names.split(' ').flatMap((ending): [string, Help][] => {
    const example = (line: string) =>
      sign && `cmp eax, ebx\n${line.padEnd(22)} ; if EAX ${sign} EBX`;
    const rest = `It looks at the flags: ${flags}.`;
    return [
      [
        `j${ending}`,
        {
          text: `Jumps if ${meaning}. ${rest}`,
          example: sign && `${example(`j${ending} .there`)}\n.there:`,
          flags: none,
        },
      ],
      [
        `set${ending}`,
        {
          text: `Writes 1 to a byte if ${meaning}, and 0 if not. ${rest}`,
          example: example(`set${ending} al`),
          flags: none,
        },
      ],
      [
        `cmov${ending}`,
        {
          text: `Copies a value only if ${meaning}. ${rest}`,
          example: example(`cmov${ending} ecx, edx`),
          flags: none,
        },
      ],
    ];
  }),
);

/** The help for every instruction, by its name in lower case. */
export const instructionHelp = new Map(
  [...instructions, ...series, ...conditional].flatMap(([names, help]) =>
    names.split(' ').map((name): [string, Help] => [name, help]),
  ),
);
