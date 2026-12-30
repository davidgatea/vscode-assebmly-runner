import assert from 'node:assert/strict';
import { declared, defines, linkComments } from '../../modules';

const source = (code: string) => ({ file: 'main.asm', code });

describe('declared', () => {
  it('finds the names in every way NASM accepts', () => {
    const code = [
      'global start',
      '  GLOBAL one, two ; global no1',
      '[global three]',
      '\tglobal\tfour:function',
      '; global no2',
      'mov eax, global_no3',
      'globalno4 db 1',
      'extern exit',
    ].join('\r\n');
    assert.deepEqual(declared('global', source(code)), ['start', 'one', 'two', 'three', 'four']);
    assert.deepEqual(declared('extern', source(code)), ['exit']);
  });
});

describe('defines', () => {
  it('finds labels and variables, but not where they are used', () => {
    const code =
      'one:\n  two dd 1\n three resb 4\nfour equ 4\n .five:\ncall six\n; seven:\n  a.b:\n';
    for (const name of ['one', 'two', 'three', 'four', 'a.b']) {
      assert.ok(defines({ code }, name), name);
    }
    for (const name of ['five', 'six', 'seven', 'on', 'call', 'axb']) {
      assert.equal(defines({ code }, name), false, name);
    }
  });
});

describe('linkComments', () => {
  it('reads the files to link, with their lines', () => {
    const code =
      'bits 32\n; link: a.asm, "my file.asm"\n;LINK:b.asm\n; a link: no.asm\nnop ; link: no.asm\n';
    assert.deepEqual(linkComments(code), [
      { name: 'a.asm', line: 2 },
      { name: 'my file.asm', line: 2 },
      { name: 'b.asm', line: 3 },
    ]);
  });
});
