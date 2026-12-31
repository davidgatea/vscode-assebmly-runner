import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import Mocha from 'mocha';

/** Runs inside the VS Code test window. ASM_TEST_ONLY picks the tests, for example "OllyDbg|Stop". */
export function run(): Promise<void> {
  const grep = process.env.ASM_TEST_ONLY;
  const mocha = new Mocha({ ui: 'bdd', color: true, timeout: 60_000, grep });
  for (const file of readdirSync(__dirname)) {
    if (file.endsWith(process.env.ASM_TEST_PORTABLE ? '.portable.js' : '.test.js')) {
      mocha.addFile(join(__dirname, file));
    }
  }
  return new Promise((resolve, reject) => {
    mocha.run((failures) => {
      if (failures > 0) {
        reject(new Error(`${failures} tests failed.`));
      } else {
        resolve();
      }
    });
  });
}
