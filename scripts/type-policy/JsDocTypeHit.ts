import type { JsDocTypeRule } from './JsDocTypeRule.ts';

/** One wildcard type token in a JSDoc tag, at its one-based source line. */
export type JsDocTypeHit = Readonly<{ line: number; rule: JsDocTypeRule }>;
