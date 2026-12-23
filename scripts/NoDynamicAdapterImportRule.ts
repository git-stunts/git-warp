import type { Rule } from 'eslint';

type ImportSource = Parameters<NonNullable<Rule.RuleListener['ImportExpression']>>[0]['source'];

const ADAPTER_PATH = /(?:^|\/)infrastructure\//u;

function namesAdapter(source: ImportSource): boolean {
  if (source.type === 'Literal') {
    return typeof source.value === 'string' && ADAPTER_PATH.test(source.value);
  }
  return source.type === 'TemplateLiteral' && source.quasis.some(({ value }) => ADAPTER_PATH.test(value.raw));
}

/**
 * Refuses a dynamic `import()` of an `infrastructure/` path in core code
 * (#1270). `no-restricted-imports` reads static imports only. This is a rule of
 * its own, not a `no-restricted-syntax` selector, so that a suppression of it
 * cannot also silence the wall-clock and entropy bans on the same line.
 */
const NoDynamicAdapterImportRule: Rule.RuleModule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      dynamicAdapterImport: 'Anti-sludge (0025D): core code (src/domain/** and src/ports/**) must not import adapters dynamically. Receive the capability through an injected port.',
    },
  },
  create(context) {
    return {
      ImportExpression(node): void {
        if (!namesAdapter(node.source)) {
          return;
        }
        context.report({ node, messageId: 'dynamicAdapterImport' });
      },
    };
  },
};

export default NoDynamicAdapterImportRule;
