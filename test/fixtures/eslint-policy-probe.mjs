import console from 'node:console';
import { join } from 'node:path';
import process from 'node:process';
import { ESLint } from 'eslint';

// Lints the four policy inputs of dependency-glob-compatibility.test.ts in one
// process, so the configuration loads once and the typed program builds once.
// The parent test owns the time bound and kills this process when it is hit.
const ERROR_SEVERITY = 2;
const root = process.cwd();
const eslint = new ESLint({ cwd: root });
const lint = async (text, file) => {
  const results = await eslint.lintText(text, { filePath: join(root, file), warnIgnored: false });
  return {
    results: results.length,
    errors: results.reduce((total, result) => total + result.errorCount, 0),
    messages: results.flatMap((result) => result.messages).map((message) => `${message.severity === ERROR_SEVERITY ? 'error' : 'warning'} ${message.ruleId ?? 'fatal'}: ${message.message}`),
  };
};

const report = {
  valid: await lint('export const value = 1;\n', 'test/glob-probe.js'),
  typed: await lint('export function identity(value: number): number { return value; }\n', 'test/unit/scripts/dependency-glob-compatibility.test.ts'),
  invalid: await lint('const unused = 1;\n', 'test/glob-probe.js'),
  ignoredPath: await eslint.isPathIgnored(join(root, 'dist/glob-probe.js')),
  ignored: await lint('const unused = 1;\n', 'dist/glob-probe.js'),
};
console.log(JSON.stringify(report));
