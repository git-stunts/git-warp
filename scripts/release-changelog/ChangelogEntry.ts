import ReleaseChangelogError from './ReleaseChangelogError.ts';

const LINE = /^(?:[-*] )?(?<section>[^:]+):(?<text>.*)$/u;

/** One changelog bullet and the section that holds it. */
export default class ChangelogEntry {
  /** The section names that `CHANGELOG.md` uses, in the order that a new release section lists them. */
  static readonly SECTIONS: readonly string[] = Object.freeze([
    'Release notes', 'Compatibility', 'Breaking', 'Added', 'Changed', 'Deprecated', 'Removed', 'Fixed',
    'Performance', 'Security', 'Packaging', 'Documentation',
  ]);

  readonly section: string;
  readonly text: string;

  constructor({ section, text }: { readonly section: string; readonly text: string }) {
    if (!ChangelogEntry.SECTIONS.includes(section)) {
      throw new ReleaseChangelogError(`"${section}" is not a changelog section; use one of: ${ChangelogEntry.SECTIONS.join(', ')}`);
    }
    if (text.length === 0 || text !== text.trim() || text.includes('\n')) {
      throw new ReleaseChangelogError(`the ${section} entry must have one line of text`);
    }
    this.section = section;
    this.text = text;
    Object.freeze(this);
  }

  /** Reads `<Section>: <text>`, with or without a list marker. */
  static fromLine(line: string): ChangelogEntry {
    const groups = LINE.exec(line)?.groups;
    return new ChangelogEntry({ section: groups?.['section'] ?? line, text: (groups?.['text'] ?? '').trim() });
  }

  bullet(): string {
    return `- ${this.text}`;
  }
}
