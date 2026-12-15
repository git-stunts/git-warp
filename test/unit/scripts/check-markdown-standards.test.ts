import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkCaptions,
  checkMarkdownStandards,
  checkShellPrompts,
  checkUnwrappedProse,
  isExemptPath,
  isMaintainedDoc,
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
      'created: 2026-12-13T07:10:00Z',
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

  it('rejects missing frontmatter', () => {
    const issues = validateFrontmatter('docs/topics/example.md', '# Heading only\n');
    expect(issues.map((item) => item.rule)).toEqual(['frontmatter-missing']);
  });

  it('rejects malformed YAML frontmatter', () => {
    const issues = validateFrontmatter('docs/topics/example.md', '---\ntitle: [unterminated\n---\n');
    expect(issues.map((item) => item.rule)).toEqual(['frontmatter-invalid']);
  });

  it('rejects disallowed keys, missing required fields, invalid type, and invalid timestamps', () => {
    const content = [
      '---',
      'title: ""',
      'type: guide',
      'created: 2026-12-15',
      'updated: not-a-date',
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
});

describe('checkUnwrappedProse', () => {
  it('accepts unwrapped paragraphs, lists, tables, blockquotes, HTML blocks, and code fences', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      'This is a single unwrapped paragraph that stays on one line.',
      '',
      '> Blockquote line one',
      '> Blockquote line two',
      '',
      '| A | B |',
      '| --- | --- |',
      '| 1 | 2 |',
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

  it('detects multi-line wrapped paragraphs outside code fences', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Heading',
      '',
      'This paragraph was wrapped',
      'onto a second line.',
      '',
    ].join('\n');
    const issues = checkUnwrappedProse('docs/topics/example.md', content);
    expect(issues).toHaveLength(1);
    expect(issues[0]?.rule).toBe('unwrapped-prose');
    expect(issues[0]?.line).toBe(12);
  });
});

describe('checkShellPrompts', () => {
  it('rejects $ prompts inside copyable bash and sh code blocks', () => {
    const content = [
      '```bash',
      '$ npm test',
      '```',
      '',
      '```sh',
      '  $ git status',
      '```',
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
    expect(issues).toHaveLength(2);
    expect(issues.map((item) => item.line)).toEqual([2, 6]);
    expect(issues.every((item) => item.rule === 'shell-prompt')).toBe(true);
  });
});

describe('checkCaptions', () => {
  it('accepts italicized captions after tables, code blocks, and Mermaid figures', () => {
    const content = [
      VALID_FRONTMATTER,
      '# Captioned doc',
      '',
      'Intro paragraph.',
      '',
      '| Key | Value |',
      '| --- | --- |',
      '| a | b |',
      '',
      '_Table 1. Example values._',
      '',
      '```bash',
      'npm run lint:md',
      '```',
      '',
      '_Listing 1. Run Markdown lint._',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '_Figure 1. Simple flow._',
      '',
      'Closing sentence.',
      '',
    ].join('\n');
    expect(checkCaptions('docs/topics/new.md', content)).toEqual([]);
  });

  it('rejects missing or mismatched captions on tables, code blocks, and Mermaid blocks', () => {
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
      '```bash',
      'echo ok',
      '```',
      '',
      'Plain prose instead of listing caption.',
      '',
      '```mermaid',
      'flowchart LR',
      '  A --> B',
      '```',
      '',
      '_Listing 1. Wrong caption kind for a diagram._',
      '',
    ].join('\n');
    const issues = checkCaptions('docs/topics/new.md', content);
    expect(issues).toHaveLength(3);
    expect(issues.every((item) => item.rule === 'missing-caption')).toBe(true);
  });
});

describe('checkMarkdownStandards integration', () => {
  it('enforces prompt rules on modified docs and caption rules only on newly added docs', () => {
    withTempDir((dir) => {
      writeFixture(
        dir,
        'docs/topics/modified.md',
        `${VALID_FRONTMATTER}# Modified\n\n\`\`\`bash\n$ echo bad\n\`\`\`\n`,
      );
      writeFixture(
        dir,
        'docs/topics/added.md',
        `${VALID_FRONTMATTER}# Added\n\n\`\`\`bash\necho ok\n\`\`\`\n`,
      );
      const issues = checkMarkdownStandards({
        root: dir,
        runWideMd: false,
        changedDocs: {
          added: ['docs/topics/added.md'],
          modified: ['docs/topics/modified.md'],
        },
      });
      expect(issues).toHaveLength(2);
      expect(issues.map((item) => `${item.filePath}:${item.rule}`).sort()).toEqual([
        'docs/topics/added.md:missing-caption',
        'docs/topics/modified.md:shell-prompt',
      ]);
    });
  });

  it('detects added and modified docs from git history when --changed-base is passed', () => {
    withTempDir((dir) => {
      const git = (args: readonly string[]): void => {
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
      };
      git(['init', '-q']);
      writeFixture(dir, 'docs/topics/existing.md', `${VALID_FRONTMATTER}# Existing\n\nClean prose.\n`);
      git(['add', '.']);
      git(['commit', '-q', '-m', 'base']);
      git(['branch', '-M', 'main']);

      writeFixture(
        dir,
        'docs/topics/new-page.md',
        `${VALID_FRONTMATTER}# New\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n`,
      );
      git(['add', 'docs/topics/new-page.md']);

      const result = spawnSync(process.execPath, [CHECKER_SCRIPT, '--changed-base', 'main'], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('docs/topics/new-page.md');
      expect(result.stderr).toContain('missing-caption');
    });
  });

  it('passes against the live repository', () => {
    const issues = checkMarkdownStandards({ root: REPO_ROOT, runWideMd: false });
    expect(issues).toEqual([]);
  });
});
