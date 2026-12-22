import { readdir } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';

const SKIPPED_DIRECTORIES = new Set(['.git', 'coverage', 'dist', 'node_modules']);

/** The Markdown files of one repository that Mermaid validation reads. */
export default class TrackedMarkdownFiles {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
    Object.freeze(this);
  }

  /** Absolute paths, sorted. */
  async list(): Promise<readonly string[]> {
    return Object.freeze([...(await listMarkdownFiles(this.root))].sort());
  }
}

async function listMarkdownFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const paths: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) {
        paths.push(...(await listMarkdownFiles(path)));
      }
    } else if (entry.isFile() && extname(entry.name) === '.md') {
      paths.push(path);
    }
  }
  return paths;
}
