export type StandardIssue = Readonly<{
  readonly filePath: string;
  readonly line: number;
  readonly rule: string;
  readonly message: string;
}>;

export type ChangedDocs = Readonly<{
  readonly added: readonly string[];
  readonly modified: readonly string[];
}>;

export type CheckOptions = Readonly<{
  readonly root: string;
  readonly changedBase?: string;
  readonly changedDocs?: ChangedDocs;
  readonly runWideMd?: boolean;
  readonly wideMdCommand?: string;
}>;

export type FenceState = Readonly<{
  readonly ch: string;
  readonly len: number;
  readonly lang: string;
  readonly quoteDepth: number;
  /** Spaces before the opening marker, after the blockquote markers. */
  readonly indent: number;
  /** Content indentation of the list item that holds the fence; 0 for none. */
  readonly containerIndent: number;
}>;

const FRONTMATTER_ROOTS = new Set(['README.md', 'ARCHITECTURE.md', 'CONTRIBUTING.md', 'SECURITY.md']);
const EXEMPT_FILES = new Set([
  'AGENTS.md',
  'CHANGELOG.md',
  'ROADMAP.md',
  '.github/pull_request_template.md',
  'docs/topics/vocabulary.generated.md',
]);
const EXEMPT_PREFIXES: readonly string[] = ['.github/ISSUE_TEMPLATE/'];

export function createIssue(filePath: string, line: number, rule: string, message: string): StandardIssue {
  return Object.freeze({ filePath, line, rule, message });
}

export function isExemptPath(relPath: string): boolean {
  return EXEMPT_FILES.has(relPath) || EXEMPT_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

export function requiresFrontmatter(relPath: string): boolean {
  if (!relPath.endsWith('.md') || isExemptPath(relPath)) {
    return false;
  }
  return relPath.startsWith('docs/') || FRONTMATTER_ROOTS.has(relPath);
}

export function isMaintainedDoc(relPath: string): boolean {
  return relPath.endsWith('.md') && relPath.startsWith('docs/') && !isExemptPath(relPath);
}
