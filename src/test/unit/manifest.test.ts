import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

interface Contribution {
  command: string;
  when?: string;
  key?: string;
}

interface Step {
  id: string;
  description: string;
  media: { image?: string; markdown?: string };
}

interface Manifest {
  activationEvents?: string[];
  main: string;
  icon: string;
  contributes: {
    languages: { id: string; extensions: string[]; configuration: string }[];
    grammars: { language: string; path: string }[];
    commands: { command: string }[];
    keybindings: Contribution[];
    menus: Record<string, Contribution[]>;
    configuration: {
      properties: Record<string, { markdownDeprecationMessage?: string }>;
    };
    configurationDefaults?: Record<string, unknown>;
    walkthroughs: { steps: Step[] }[];
  };
}

const root = join(__dirname, '../../..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as Manifest;
const { commands, keybindings, menus, configuration, configurationDefaults } = manifest.contributes;
const menuItems = Object.values(menus).flat();
const steps = manifest.contributes.walkthroughs.flatMap((walkthrough) => walkthrough.steps);

/** The file extensions a `when` clause accepts, or undefined if it accepts every file. */
function extensionPattern(when = ''): RegExp | undefined {
  const match = /resourceExtname =~ \/(.+?)\/i/.exec(when);
  return match ? new RegExp(match[1], 'i') : undefined;
}

describe('package.json', () => {
  for (const key of ['f5', 'f6', 'f7']) {
    it(`takes over ${key} only in assembly files`, () => {
      const [binding, ...others] = keybindings.filter((item) => item.key === key);
      assert.ok(others.every((item) => item.when?.startsWith('terminalFocus && asm.ownTerminal')));
      const pattern = extensionPattern(binding?.when);
      assert.ok(pattern, `${key} is bound in every file type`);
      for (const extension of ['.asm', '.ASM', '.nasm']) {
        assert.match(extension, pattern);
      }
      for (const extension of ['.py', '.js', '.asmx', '']) {
        assert.doesNotMatch(extension, pattern);
      }
    });
  }

  it('lets F5 and F6 work again while its own terminal has the focus', () => {
    const inTerminal = keybindings.filter((item) => item.when?.includes('asm.ownTerminal'));
    assert.deepEqual(
      inTerminal.map((item) => [item.key, item.command]),
      [
        ['f5', 'asm.debug'],
        ['f6', 'asm.run'],
      ],
    );
    // Without this, the terminal sends the keys to PowerShell.
    assert.deepEqual(configurationDefaults?.['terminal.integrated.commandsToSkipShell'], [
      'asm.debug',
      'asm.run',
    ]);
  });

  it('shows the run and debug menu items only in assembly files', () => {
    const items = menuItems.filter((item) => ['asm.run', 'asm.debug'].includes(item.command));
    assert.equal(items.length, 4);
    for (const item of items) {
      assert.ok(extensionPattern(item.when), `${item.command}: ${item.when}`);
    }
  });

  it('takes over F5 and F6 in a new file only when its language is NASM', () => {
    for (const key of ['f5', 'f6']) {
      const [{ when = '' }] = keybindings.filter((item) => item.key === key);
      const [, untitled] = when.split(' || ');
      assert.match(untitled, /resourceScheme == untitled && resourceLangId == nasm32/, key);
    }
  });

  it('turns every key and menu item off with one setting, also with its old name', () => {
    const items = [...keybindings, ...menus['editor/context']];
    for (const { key, command, when = '' } of items.filter((item) => item.command !== 'asm.stop')) {
      for (const part of when.split(' || ')) {
        assert.match(part, /config\.asm\.keysAndMenu\b/, `${key} ${command}`);
        assert.match(part, /config\.asm\.showRunCommandInEditorContextMenu\b/, `${key} ${command}`);
      }
    }
  });

  it('only refers to commands that exist', () => {
    const known = commands.map((item) => item.command);
    const links = steps.flatMap(({ description }) =>
      [...description.matchAll(/\(command:([\w.]+)\)/g)].map(([, command]) => ({ command })),
    );
    assert.ok(links.length >= 4);
    for (const item of [...keybindings, ...menuItems, ...links]) {
      assert.ok(known.includes(item.command), item.command);
    }
  });

  it('says for every old setting what replaces it', () => {
    const { properties } = configuration;
    const old = Object.values(properties).flatMap((item) => item.markdownDeprecationMessage ?? []);
    assert.equal(old.length, 6);
    for (const message of old) {
      const name = /`#(.+?)#`/.exec(message)?.[1] ?? '';
      assert.ok(name in properties && !properties[name].markdownDeprecationMessage, message);
    }
  });

  it('has colors and comments for the files that it runs, and for no other ones', () => {
    const { languages, grammars } = manifest.contributes;
    assert.equal(languages.length, 1);
    assert.deepEqual(languages[0].extensions, ['.asm', '.nasm']);
    assert.equal(grammars[0].language, languages[0].id);
  });

  it('publishes every file that it refers to', () => {
    const { languages, grammars } = manifest.contributes;
    const included = readFileSync(join(root, '.vscodeignore'), 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.startsWith('!'))
      .map((line) => new RegExp(`^${line.slice(1).replace(/\./g, '\\.').replace('*', '[^/]+')}$`));
    for (const file of [
      manifest.main,
      manifest.icon,
      languages[0].configuration,
      grammars[0].path,
      ...steps.map(({ media }) => media.image ?? media.markdown ?? ''),
    ]) {
      const path = file.replace(/^\.\//, '');
      assert.ok(existsSync(join(root, path)), path);
      assert.ok(
        included.some((pattern) => pattern.test(path)),
        `${path} is not in .vscodeignore`,
      );
    }
  });

  it('has no setting that does nothing', () => {
    const source = readdirSync(join(root, 'src'), { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => readFileSync(join(root, 'src', entry.name), 'utf8'))
      .join('\n');
    const clauses = [...keybindings, ...menuItems].map((item) => item.when ?? '').join('\n');
    const unused = Object.keys(configuration.properties).filter(
      (name) => !source.includes(`'${name}'`) && !clauses.includes(`config.${name}`),
    );
    assert.deepEqual(unused, []);
  });

  it('does not start with VS Code, only when a command is used', () => {
    assert.deepEqual(manifest.activationEvents ?? [], []);
  });
});
