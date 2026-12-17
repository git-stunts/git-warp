import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkCaptions,
  checkMarkdownStandards,
  checkShellPrompts,
  checkUnwrappedProse,
  checkWithWideMd,
  isExemptPath,
  isMaintainedDoc,
  parseCliArgs,
  requiresFrontmatter,
  validateFrontmatter,
} from '../../../scripts/check-markdown-standards.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CHECKER_SCRIPT = join(REPO_ROOT, 'scripts/check-markdown-standards.ts');

const VALID_FRONTMATTER = [
  '---',
  'title: Example guide',
  'summary: Explains how to verify Markdown documentation standards.',
  'type: how-to',
  'visibility: public',
  'created: 2026-12-15T09:00:00-08:00',
  '---',
  '',
].join('\n');

function withTempDir<T>(fn: (dir: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'git-warp-md-standards-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeFixture(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function runGit(dir: string, args: readonly string[]): void {
  const res = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
  expect(res.status, `${args.join(' ')}: ${res.stderr}`).toBe(0);
}

function initGitRepo(dir: string, files: readonly (readonly [string, string])[]): void {
  runGit(dir, ['init', '-q']);
  for (const [relPath, content] of files) {
    writeFixture(dir, relPath, content);
  }
  runGit(dir, ['add', '.']);
  runGit(dir, ['commit', '-q', '-m', 'base']);
  runGit(dir, ['branch', '-M', 'main']);
}

describe('markdown standards path classification', () => {
  it('exempts tool-owned, compiled, template, and generated files', () => {
    for (const rel of [
      'AGENTS.md',
      'CHANGELOG.md',
      'ROADMAP.md',
      '.github/pull_request_template.md',
      '.github/ISSUE_TEMPLATE/bug.md',
      'docs/topics/vocabulary.generated.md',
    ]) {
      expect(isExemptPath(rel), rel).toBe(true);
      expect(requiresFrontmatter(rel), rel).toBe(false);
      expect(isMaintainedDoc(rel), rel).toBe(false);
    }
  });

  it('requires frontmatter on maintained docs and root public pages only', () => {
    for (const rel of ['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'SECURITY.md', 'docs/topics/cli.md']) {
      expect(requiresFrontmatter(rel), rel).toBe(true);
    }
    for (const rel of ['CODE_OF_CONDUCT.md', '.github/RELEASE.md', 'fixtures/v19/pre-worldline/README.md']) {
      expect(requiresFrontmatter(rel), rel).toBe(false);
    }
  });
});

describe('validateFrontmatter', () => {
  it('accepts valid house-style frontmatter with required and optional Table 8 keys', () => {
    const content = [
      '---',
      'title: Reference page',
      'subtitle: Exact schema keys',
      'summary: Documents all valid frontmatter keys.',
      'type: reference',
      'audience: maintainers',
      'visibility: public',
      'status: accepted',
      'version: 1.0.0',
      'authors: [James Ross]',
      'created: 2024-02-29T07:10:00Z',
      'updated: 2026-12-15T09:00:00-08:00',
      'related: [git-stunts/git-warp#1504]',
      'generated_by: node scripts/check-source-backed-reference.ts --write',
      '---',
      '',
      '# Reference page',
      '',
    ].join('\n');
    expect(validateFrontmatter('docs/topics/example.md', content)).toEqual([]);
  });

  it('rejects missing frontmatter and malformed YAML', () => {
    expect(validateFrontmatter('docs/topics/example.md', '# Heading only\n').map((i) => i.rule)).toEqual(['frontmatter-missing']);
    expect(validateFrontmatter('docs/topics/example.md', '---\ntitle: [unterminated\n---\n').map((i) => i.rule)).toEqual(['frontmatter-invalid']);
  });

  it('rejects disallowed keys, missing required fields, invalid type, and impossible calendar timestamps', () => {
    const content = [
      '---',
      'title: ""',
      'type: guide',
      'created: 2026-99-99T99:99:99Z',
      'updated: 2026-02-30T00:00:00Z',
      'visibility: secret',
      'status: archived',
      'tags: [bad]',
      '---',
      '',
      '# Broken',
    ].join('\n');
    const rules = validateFrontmatter('docs/topics/example.md', content).map((item) => item.rule);
    expect(rules).toContain('frontmatter-key');
    expect(rules).toContain('frontmatter-required');
    expect(rules).toContain('frontmatter-type');
    expect(rules).toContain('frontmatter-created');
    expect(rules).toContain('frontmatter-updated');
    expect(rules).toContain('frontmatter-visibility');
    expect(rules).toContain('frontmatter-status');
  });

  it('rejects impossible non-leap Feb 29 dates', () => {
    const content = [
      '---',
      'title: Bad date',
      'summary: Uses impossible Feb 29 on a non-leap year.',
      'type: reference',
      'created: 2025-02-29T00:00:00Z',
      '---',
      '',
    ].join('\n');
    expect(validateFrontmatter('docs/topics/example.md', content).map((i) => i.rule)).toEqual(['frontmatter-created']);
  });
});

describe('checkUnwrappedProse', () => {
  it('accepts unwrapped paragraphs, GFM alerts, block HTML, inline code spans, and code fences', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      'This is a single unwrapped paragraph that stays on one line.',
      '',
      '> [!NOTE]',
      '> Single-line note body.',
      '>',
      '> Second single-line paragraph in quote.',
      '',
      '```foo``` is an inline code span on its own line.',
      '',
      'Another unwrapped paragraph that must still be checked.',
      '',
      '<div align="center">',
      '<p>Block HTML line.</p>',
      '</div>',
      '',
      '- First item',
      '  - Nested item',
      '  > Nested quote',
      '',
      '<!-- multi-line',
      'comment -->',
      'Single paragraph after comment.',
      '',
      '```text',
      'wrapped lines inside',
      'a fenced code block are ignored',
      '```',
      '',
    ].join('\n');
    expect(checkUnwrappedProse('docs/topics/example.md', content)).toEqual([]);
  });

  it('does not invert fence state on inline triple-backtick code spans', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      '```foo``` is an inline code span.',
      '',
      'This paragraph is wrapped',
      'onto a second line after the inline code span.',
      '',
    ].join('\n');
    const issues = checkUnwrappedProse('docs/topics/example.md', content);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('unwrapped-prose');
  });

  it('detects wrapped indented list items, lazy list continuations, wrapped/lazy blockquotes, and inline-HTML paragraphs', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      '- Indented bullet line one',
      '  indented bullet line two',
      '',
      '1. Numbered step one',
      '   continued on line two',
      '',
      '- Lazy list item',
      'lazy continuation line',
      '',
      '> Quoted paragraph line one',
      '> quoted paragraph line two',
      '',
      '> Lazy quoted line one',
      'lazy blockquote continuation line two',
      '',
      '<kbd>Ctrl+C</kbd> stops the process',
      'when pressed in the terminal.',
      '',
    ].join('\n');
    const issues = checkUnwrappedProse('docs/topics/example.md', content);
    expect(issues).toHaveLength(6);
    expect(issues.every((item) => item.rule === 'unwrapped-prose')).toBe(true);
  });

  it('ignores fences inside multi-line HTML comments so later wrapped prose is still caught', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      '<!--',
      '```bash',
      'echo commented out',
      '-->',
      '',
      'Wrapped prose after comment',
      'continues onto line two.',
      '',
    ].join('\n');
    const issues = checkUnwrappedProse('docs/topics/example.md', content);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('unwrapped-prose');
  });
});

describe('checkShellPrompts', () => {
  it('rejects $ prompts in top-level, blockquoted, and 4+-space indented bash/sh blocks while ignoring inline spans', () => {
    const content = [
      '```foo``` is an inline code span, not a fence.',
      '',
      '```bash',
      '$ npm test',
      '```',
      '',
      '> ```sh',
      '>   $ git status',
      '> ```',
      '',
      '- Step 1:',
      '',
      '    ```bash',
      '    $ npm run lint:md',
      '    ```',
      '',
      '```console',
      '$ npm test',
      'ok',
      '```',
      '',
      '```bash',
      'npm run lint:md',
      '```',
    ].join('\n');
    const issues = checkShellPrompts('docs/topics/example.md', content);
    expect(issues).toHaveLength(3);
    expect(issues.map((item) => item.line)).toEqual([4, 8, 14]);
    expect(issues.every((item) => item.rule === 'shell-prompt')).toBe(true);
  });

  it('ignores commented-out bash fences with $ prompts inside multi-line HTML comments', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Commented snippet',
      '',
      '<!--',
      '```bash',
      '$ npm test',
      '```',
      '-->',
      '',
      '```bash',
      'npm test',
      '```',
      '',
    ].join('\n');
    expect(checkShellPrompts('docs/topics/example.md', content)).toEqual([]);
  });
});

describe('checkCaptions', () => {
  it('accepts italicized captions after tables, code blocks, Mermaid figures, comments, and indented/blockquoted fences', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Captioned doc',
      '',
      '| Key | Value |',
      '| --- | --- |',
      '| a | b |',
      '',
      '<!-- multi-line',
      'comment before caption -->',
      '_Table 1. Example values._',
      '',
      '> ```bash',
      '> npm run lint:md',
      '> ```',
      '>',
      '> _Listing 1. Blockquoted command._',
      '',
      '- Step:',
      '',
      '    ```mermaid',
      '    flowchart LR',
      '      A --> B',
      '    ```',
      '',
      '    _Figure 1. Indented flow._',
      '',
    ].join('\n');
    expect(checkCaptions('docs/topics/new.md', content)).toEqual([]);
  });

  it('rejects missing or mismatched captions including blockquoted and 4+-space indented fences', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Uncaptioned doc',
      '',
      '| Key | Value |',
      '| --- | --- |',
      '| a | b |',
      '',
      'Plain prose instead of table caption.',
      '',
      '> ```bash',
      '> echo ok',
      '> ```',
      '',
      '- Step:',
      '',
      '    ```mermaid',
      '    flowchart LR',
      '      A --> B',
      '    ```',
      '',
      '    _Listing 1. Wrong caption kind._',
      '',
    ].join('\n');
    const issues = checkCaptions('docs/topics/new.md', content);
    expect(issues).toHaveLength(3);
    expect(issues.every((item) => item.rule === 'missing-caption')).toBe(true);
  });

  it('flushes an open table before an HTML comment so two comment-separated tables cannot merge', () => {
    const missingFirstCaption = [
      VALID_FRONTMATTER,
      '# Two tables',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '<!-- separator comment -->',
      '| C | D |',
      '| --- | --- |',
      '| 3 | 4 |',
      '',
      '_Table 2. Second table caption._',
      '',
    ].join('\n');
    const issues = checkCaptions('docs/topics/new.md', missingFirstCaption);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('missing-caption');

    const captionedAfterComment = [
      VALID_FRONTMATTER,
      '# Comment before caption',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
      '<!-- comment immediately before caption -->',
      '_Table 1. Valid caption after comment._',
      '',
    ].join('\n');
    expect(checkCaptions('docs/topics/new.md', captionedAfterComment)).toEqual([]);
  });
});

describe('CLI parsing and wide-md spawn handling', () => {
  it('fails closed when --changed-base has a missing or flag-like value', () => {
    expect(parseCliArgs(['--changed-base']).kind).toBe('error');
    expect(parseCliArgs(['--changed-base', '--other']).kind).toBe('error');
    expect(parseCliArgs(['--changed-base=']).kind).toBe('error');
    expect(parseCliArgs(['--changed-base', 'origin/main'])).toEqual({ kind: 'ok', changedBase: 'origin/main' });
  });

  it('exits non-zero when --changed-base has no value on CLI', () => {
    const result = spawnSync(process.execPath, [CHECKER_SCRIPT, '--changed-base'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('--changed-base requires a non-empty git ref value');
  });

  it('fails closed on non-ENOENT wide-md spawn errors while tolerating ENOENT', () => {
    withTempDir((dir) => {
      writeFixture(dir, 'docs/topics/ok.md', `${VALID_FRONTMATTER}# Ok\n\nClean.\n`);
      const nonExec = join(dir, 'not-executable');
      writeFileSync(nonExec, '#!/bin/sh\necho hi\n', 'utf8');
      chmodSync(nonExec, 0o644);

      const enoentIssues = checkWithWideMd(dir, ['docs/topics/ok.md'], join(dir, 'missing-wide-md'));
      expect(enoentIssues).toEqual([]);

      const eaccesIssues = checkWithWideMd(dir, ['docs/topics/ok.md'], nonExec);
      expect(eaccesIssues).toHaveLength(1);
      expect(eaccesIssues[0]?.rule).toBe('wide-md-error');
    });
  });
});

describe('checkMarkdownStandards git integration', () => {
  it('detects both added (captions) and modified (shell prompts) docs against --changed-base', () => {
    withTempDir((dir) => {
      initGitRepo(dir, [
        ['docs/topics/existing.md', `${VALID_FRONTMATTER}# Existing\n\nClean prose.\n`],
      ]);
      writeFixture(dir, 'docs/topics/existing.md', `${VALID_FRONTMATTER}# Existing\n\n\`\`\`bash\n$ echo bad\n\`\`\`\n`);
      writeFixture(dir, 'docs/topics/new-page.md', `${VALID_FRONTMATTER}# New\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n`);
      runGit(dir, ['add', '.']);

      const result = spawnSync(process.execPath, [CHECKER_SCRIPT, '--changed-base', 'main'], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('docs/topics/existing.md');
      expect(result.stderr).toContain('shell-prompt');
      expect(result.stderr).toContain('docs/topics/new-page.md');
      expect(result.stderr).toContain('missing-caption');
    });
  });

  it('detects renamed docs as modified and copied docs as added', () => {
    withTempDir((dir) => {
      const longBody = `${VALID_FRONTMATTER}# Source\n\n${'Unique shared sentence for rename and copy detection. '.repeat(8)}\n`;
      initGitRepo(dir, [
        ['docs/topics/orig.md', longBody],
        ['docs/topics/copy-src.md', longBody],
      ]);
      runGit(dir, ['mv', 'docs/topics/orig.md', 'docs/topics/renamed.md']);
      writeFixture(dir, 'docs/topics/renamed.md', `${longBody}\n\`\`\`bash\n$ echo bad\n\`\`\`\n`);
      writeFixture(dir, 'docs/topics/copied.md', `${longBody}\n\`\`\`bash\necho ok\n\`\`\`\n`);
      runGit(dir, ['add', '.']);

      const issues = checkMarkdownStandards({ root: dir, changedBase: 'main', runWideMd: false });
      expect(issues.map((i) => `${i.filePath}:${i.rule}`).sort()).toEqual([
        'docs/topics/copied.md:missing-caption',
        'docs/topics/renamed.md:shell-prompt',
      ]);
    });
  });

  it('fails closed on invalid --changed-base and unresolved GITHUB_BASE_REF, and resolves valid GITHUB_BASE_REF', () => {
    withTempDir((dir) => {
      initGitRepo(dir, [['docs/topics/existing.md', `${VALID_FRONTMATTER}# Existing\n\nClean.\n`]]);
      const invalidExplicit = checkMarkdownStandards({ root: dir, changedBase: 'does-not-exist', runWideMd: false });
      expect(invalidExplicit.map((i) => i.rule)).toEqual(['changed-base-invalid']);

      const unresolvedEnv = spawnSync(process.execPath, [CHECKER_SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_BASE_REF: 'main' },
      });
      expect(unresolvedEnv.status).toBe(1);
      expect(unresolvedEnv.stderr).toContain('changed-base-invalid');

      runGit(dir, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      writeFixture(dir, 'docs/topics/existing.md', `${VALID_FRONTMATTER}# Existing\n\n\`\`\`bash\n$ echo bad\n\`\`\`\n`);
      const resolvedEnv = spawnSync(process.execPath, [CHECKER_SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, GITHUB_BASE_REF: 'main' },
      });
      expect(resolvedEnv.status).toBe(1);
      expect(resolvedEnv.stderr).toContain('shell-prompt');
    });
  });

  it('handles unstaged working-tree deletions without crashing', () => {
    withTempDir((dir) => {
      initGitRepo(dir, [
        ['docs/topics/keep.md', `${VALID_FRONTMATTER}# Keep\n\nClean.\n`],
        ['docs/topics/deleted.md', `${VALID_FRONTMATTER}# Deleted\n\nClean.\n`],
      ]);
      unlinkSync(join(dir, 'docs/topics/deleted.md'));
      expect(checkMarkdownStandards({ root: dir, runWideMd: false })).toEqual([]);
    });
  });

  it('passes against the live repository', () => {
    const issues = checkMarkdownStandards({ root: REPO_ROOT, runWideMd: false });
    expect(issues).toEqual([]);
  });
});

describe('container-aware fences and comments (PR #1505 review)', () => {
  const FILE = 'docs/topics/example.md';
  const lineNumbers = (issues: readonly { readonly line: number }[]): number[] => issues.map((item) => item.line);

  it('ends a blockquoted fence when its blockquote ends, so later blocks are still checked', () => {
    const prompt = ['> ```text', '> example', '', '```bash', '$ echo bad', '```', ''].join('\n');
    expect(lineNumbers(checkShellPrompts(FILE, prompt))).toEqual([5]);

    const prose = ['> ```text', '> example', '', 'Wrapped prose after the quote', 'continues on a second line.', ''].join('\n');
    expect(lineNumbers(checkUnwrappedProse(FILE, prose))).toEqual([5]);

    const uncaptioned = ['> ```text', '> example', '', '```bash', 'echo ok', '```', '', '_Listing 2. Outside command._', ''].join('\n');
    const issues = checkCaptions(FILE, uncaptioned);
    expect(issues.map((item) => `${item.line}:${item.rule}`)).toEqual(['2:missing-caption']);
    expect(issues[0]?.message).toContain('text block');

    const captioned = ['> ```text', '> example', '', '_Listing 1. Quoted example._', ''].join('\n');
    expect(checkCaptions(FILE, captioned)).toEqual([]);
  });

  it('treats a blockquoted HTML comment as hidden content', () => {
    const hiddenFence = ['> <!--', '> ```bash', '> $ echo hidden', '> ```', '> -->', ''].join('\n');
    expect(checkShellPrompts(FILE, hiddenFence)).toEqual([]);
    expect(checkCaptions(FILE, hiddenFence)).toEqual([]);

    const hiddenProse = ['> <!--', '> hidden line one', '> hidden line two', '> -->', ''].join('\n');
    expect(checkUnwrappedProse(FILE, hiddenProse)).toEqual([]);
  });

  it('ends a blockquoted HTML comment when its blockquote ends', () => {
    const content = ['> <!--', '> hidden', '', '```bash', '$ echo bad', '```', ''].join('\n');
    expect(lineNumbers(checkShellPrompts(FILE, content))).toEqual([5]);
    expect(checkCaptions(FILE, content).map((item) => `${item.line}:${item.rule}`)).toEqual(['6:missing-caption']);
  });

  it('reports a code fence that is still open at the end of the file', () => {
    const topLevel = checkCaptions(FILE, ['# New', '', '```bash', 'echo ok', ''].join('\n'));
    expect(topLevel.map((item) => `${item.line}:${item.rule}`)).toEqual(['3:missing-caption']);
    expect(topLevel[0]?.message).toContain('unclosed bash block');

    const quoted = checkCaptions(FILE, ['> ```mermaid', '> flowchart LR'].join('\n'));
    expect(quoted.map((item) => `${item.line}:${item.rule}`)).toEqual(['1:missing-caption']);
    expect(quoted[0]?.message).toContain('_Figure');
  });

  it('tells the reader to close a fence that is still open at the end of the file', () => {
    const issues = checkCaptions(FILE, ['# New', '', '```bash', 'echo ok', ''].join('\n'));
    expect(issues.map((item) => item.message)).toEqual([
      'Close the unclosed bash block: its fence is still open at the end of the file. Then add an italicized caption (_Listing ..._) after it.',
    ]);
  });
});

describe('indented paragraph continuations (PR #1505 review)', () => {
  const FILE = 'docs/topics/example.md';
  const lineNumbers = (content: string): number[] => checkUnwrappedProse(FILE, content).map((item) => item.line);

  it('reports an indented continuation of a paragraph or of a blockquote paragraph', () => {
    expect(lineNumbers(['First part', ' continued here.', ''].join('\n'))).toEqual([2]);
    expect(lineNumbers(['First part', '    continued with four spaces.', ''].join('\n'))).toEqual([2]);
    expect(lineNumbers(['First part', ' continued here', ' and continued again.', ''].join('\n'))).toEqual([2, 3]);
    expect(lineNumbers(['> Quoted line one', '  lazy indented continuation', ''].join('\n'))).toEqual([2]);
  });

  it('accepts indented code, nested list items, and a continuation after a hard line break', () => {
    const content = [
      'Intro line:',
      '',
      '    indented code line one',
      '    indented code line two',
      '',
      '- item',
      '  - nested item',
      '',
      'First part  ',
      ' continued after a hard line break.',
      '',
    ].join('\n');
    expect(lineNumbers(content)).toEqual([]);
  });

  it('reports a wrapped continuation line that follows a hard line break', () => {
    const paragraph = ['First part  ', ' second line after the hard line break', ' third line is wrapped.', ''].join('\n');
    expect(lineNumbers(paragraph)).toEqual([3]);

    const listItem = ['- First item  ', '  second line after the hard line break', '  third line is wrapped.', ''].join('\n');
    expect(lineNumbers(listItem)).toEqual([3]);
  });
});

describe('non-ASCII document paths (PR #1505 review)', () => {
  it('checks tracked and changed documents whose names Git would quote', () => {
    withTempDir((dir) => {
      const clean = `${VALID_FRONTMATTER}# Page\n\nClean prose.\n`;
      const longBody = `${VALID_FRONTMATTER}# Source\n\n${'Unique shared sentence for rename detection. '.repeat(8)}\n`;
      initGitRepo(dir, [
        ['docs/topics/café.md', clean],
        ['docs/topics/über-alt.md', longBody],
      ]);
      writeFixture(dir, 'docs/topics/café.md', `${VALID_FRONTMATTER}# Page\n\nWrapped prose\ncontinues here.\n\n\`\`\`bash\n$ echo bad\n\`\`\`\n`);
      writeFixture(dir, 'docs/topics/naïve.md', `${VALID_FRONTMATTER}# New\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n`);
      runGit(dir, ['mv', 'docs/topics/über-alt.md', 'docs/topics/über.md']);
      writeFixture(dir, 'docs/topics/über.md', `${longBody}\n\`\`\`bash\n$ echo bad\n\`\`\`\n`);
      runGit(dir, ['add', '.']);

      const issues = checkMarkdownStandards({ root: dir, changedBase: 'main', runWideMd: false });
      expect(issues.map((i) => `${i.filePath}:${i.rule}`).sort()).toEqual([
        'docs/topics/café.md:shell-prompt',
        'docs/topics/café.md:unwrapped-prose',
        'docs/topics/naïve.md:missing-caption',
        'docs/topics/über.md:shell-prompt',
      ]);
    });
  });
});

describe('fence indentation and list containers (PR #1505 second review)', () => {
  const FILE = 'docs/topics/example.md';
  const promptLines = (lines: readonly string[]): number[] => checkShellPrompts(FILE, lines.join('\n')).map((item) => item.line);
  const captionIssues = (lines: readonly string[]): string[] => checkCaptions(FILE, lines.join('\n')).map((item) => `${item.line}:${item.rule}`);

  it('keeps a marker that is indented four or more spaces inside a top-level fence', () => {
    expect(promptLines(['```bash', '    ```', '$ echo bad', '```', ''])).toEqual([3]);
    expect(promptLines(['~~~sh', '    ~~~', '$ echo bad', '~~~', ''])).toEqual([3]);
    expect(captionIssues(['```bash', '    ```', 'echo ok', '```', '', '_Listing 1. One block._', ''])).toEqual([]);
  });

  it('closes a list-item fence with a marker indented up to three spaces past the item content', () => {
    const lines = ['- Step:', '', '  ```bash', '  echo ok', '     ```', '', '  _Listing 1. A command._', '', '  ```console', '  $ echo transcript', '  ```', '', '  _Listing 2. A transcript._', ''];
    expect(promptLines(lines)).toEqual([]);
    expect(captionIssues(lines)).toEqual([]);
  });

  it('ends a list-item fence at the first line outside the list item', () => {
    const outsideBlock = ['- Step:', '', '  ```text', '  example', '', '```bash', '$ echo bad', '```', '', '_Listing 2. Outside command._', ''];
    expect(promptLines(outsideBlock)).toEqual([7]);
    expect(captionIssues(outsideBlock)).toEqual(['5:missing-caption']);

    const outsideProse = ['- Step:', '', '  ```text', '  example', '', 'Wrapped prose after the list', 'continues on a second line.', ''];
    expect(checkUnwrappedProse(FILE, outsideProse.join('\n')).map((item) => item.line)).toEqual([7]);

    const ordered = ['1. Step:', '', '   ```text', '   example', '', '  This line is outside the item.', '', '```bash', '$ echo bad', '```', ''];
    expect(promptLines(ordered)).toEqual([9]);
  });

  it('keeps blank lines and less-indented body lines inside a list-item fence', () => {
    const blankInBody = ['- Step:', '', '  ```bash', '  echo one', '', '  echo two', '  ```', '', '  _Listing 1. Two commands._', ''];
    expect(captionIssues(blankInBody)).toEqual([]);
    expect(promptLines(blankInBody)).toEqual([]);

    expect(promptLines(['- Step:', '', '    ```bash', '  $ echo bad', '    ```', ''])).toEqual([4]);
  });

  it('does not end an indented fence that is not in a list item', () => {
    expect(promptLines(['Intro.', '', '  ```bash', '$ echo bad', '  ```', ''])).toEqual([4]);
  });
});

describe('tabs and thematic breaks near list-item fences (PR #1505 case finding F-13)', () => {
  const FILE = 'docs/topics/example.md';
  const promptLines = (lines: readonly string[]): number[] => checkShellPrompts(FILE, lines.join('\n')).map((item) => item.line);
  const captionIssues = (lines: readonly string[]): string[] => checkCaptions(FILE, lines.join('\n')).map((item) => `${item.line}:${item.rule}`);

  it('keeps a tab-indented code line inside a list-item fence', () => {
    const tabOnly = ['- Step:', '', '  ```bash', '\t$ echo bad', '  ```', '', '  _Listing 1. A command._', ''];
    expect(promptLines(tabOnly)).toEqual([4]);
    expect(captionIssues(tabOnly)).toEqual([]);

    const spaceThenTab = ['1. Step:', '', '   ```bash', ' \t$ echo bad', '   ```', '', '   _Listing 1. A command._', ''];
    expect(promptLines(spaceThenTab)).toEqual([4]);
    expect(captionIssues(spaceThenTab)).toEqual([]);
  });

  it('does not read a thematic break as the list item that holds a later fence', () => {
    for (const rule of ['- - -', '* * *', '-  -  -  -', ' * * * *']) {
      const lines = [rule, '', '  ```bash', '$ echo bad', '  ```', '', '_Listing 1. A command._', ''];
      expect(promptLines(lines), rule).toEqual([4]);
      expect(captionIssues(lines), rule).toEqual([]);
    }
  });

  it('still reads a list item whose text has list markers in it', () => {
    const lines = ['- a - b', '', '  ```text', '  example', '', '```bash', '$ echo bad', '```', ''];
    expect(promptLines(lines)).toEqual([7]);
  });
});
