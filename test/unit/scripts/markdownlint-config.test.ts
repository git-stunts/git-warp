import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const configPath = fileURLToPath(new URL('../../../.markdownlint.jsonc', import.meta.url));
const configSource = readFileSync(configPath, 'utf8');
const config = ts.parseJsonText(configPath, configSource);

function configObjectExpression(): ts.ObjectLiteralExpression | null {
  const statement = config.statements[0];
  const expression = statement?.expression;
  if (!expression || !ts.isObjectLiteralExpression(expression)) {
    return null;
  }
  return expression;
}

function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return null;
}

function booleanPropertyValue(propertyName: string): boolean | null {
  const expression = configObjectExpression();
  if (!expression) {
    return null;
  }

  for (const property of expression.properties) {
    if (!ts.isPropertyAssignment(property)) {
      continue;
    }
    if (propertyNameText(property.name) !== propertyName) {
      continue;
    }
    if (property.initializer.kind === ts.SyntaxKind.TrueKeyword) {
      return true;
    }
    if (property.initializer.kind === ts.SyntaxKind.FalseKeyword) {
      return false;
    }
  }

  return null;
}

function objectStringPropertyValue(parentName: string, childName: string): string | null {
  const expression = configObjectExpression();
  if (!expression) {
    return null;
  }

  for (const property of expression.properties) {
    if (!ts.isPropertyAssignment(property) || propertyNameText(property.name) !== parentName) {
      continue;
    }
    if (!ts.isObjectLiteralExpression(property.initializer)) {
      return null;
    }
    for (const child of property.initializer.properties) {
      if (
        ts.isPropertyAssignment(child) &&
        propertyNameText(child.name) === childName &&
        ts.isStringLiteral(child.initializer)
      ) {
        return child.initializer.text;
      }
    }
  }

  return null;
}

describe('markdownlint config policy', () => {
  it('parses as a JSONC object config', () => {
    expect(configObjectExpression()).not.toBeNull();
  });

  it('enforces single-step heading increments', () => {
    expect(booleanPropertyValue('MD001')).toBe(true);
  });

  it('disables line-length wrapping explicitly', () => {
    expect(booleanPropertyValue('MD013')).toBe(false);
  });

  it('allows YAML frontmatter title to coexist with a single H1 heading', () => {
    expect(objectStringPropertyValue('MD025', 'front_matter_title')).toBe('');
  });

  it('keeps fenced code block language enforcement enabled', () => {
    expect(booleanPropertyValue('MD040')).toBe(true);
  });
});
