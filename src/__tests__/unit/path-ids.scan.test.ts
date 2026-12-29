/**
 * ENG-11453 — a new backend path that pastes a raw id fails here.
 *
 * Reads the syntax tree of every production source file. Default deny: before
 * a path's `?`, the only expression allowed is a `pathId(...)` call or one of
 * the two functions that build a path themselves, whose own templates are
 * read by the same rule.
 *
 * Not covered: a path assembled away from `this.request(...)` by something
 * other than a template or a `+`, such as `Array.join`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = join(process.cwd(), 'src');
const PATH_CALLS = new Set(['pathId', 'erpLinksPath', 'enrolledFilesPath']);
const PATH_START = /^\/[a-z]/i;

function isPathCall(node: ts.Expression): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    PATH_CALLS.has(node.expression.text)
  );
}

/** The value `name` is declared with in the function around it. */
function declaredAs(name: ts.Identifier): ts.Expression | undefined {
  let value: ts.Expression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === name.text) {
      value = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.findAncestor(name, ts.isFunctionLike) ?? name.getSourceFile());
  return value;
}

/** A URLSearchParams or its text, by how it is declared and not its name. */
function isSearchParams(node: ts.Expression | undefined): boolean {
  if (node === undefined) return false;
  if (ts.isIdentifier(node)) return isSearchParams(declaredAs(node));
  if (ts.isNewExpression(node)) {
    return node.expression.getText() === 'URLSearchParams';
  }
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'toString' &&
    isSearchParams(node.expression.expression)
  );
}

/** After the `?`: a URLSearchParams (or its text), or one encoded value. */
function isQueryPart(node: ts.Expression): boolean {
  return (
    isSearchParams(node) ||
    (ts.isCallExpression(node) &&
      node.expression.getText() === 'encodeURIComponent')
  );
}

/** The optional query: `qs ? "?…" : ""`. */
function isOptionalQuery(node: ts.Expression): boolean {
  return (
    ts.isConditionalExpression(node) &&
    ts.isTemplateExpression(node.whenTrue) &&
    node.whenTrue.head.text.startsWith('?') &&
    rawParts(node.whenTrue).length === 0 &&
    ts.isStringLiteral(node.whenFalse) &&
    node.whenFalse.text === ''
  );
}

function rawParts(template: ts.TemplateExpression): ts.Node[] {
  const raw: ts.Node[] = [];
  let before = template.head.text;
  for (const { expression, literal } of template.templateSpans) {
    const allowed = before.includes('?')
      ? isQueryPart(expression)
      : isPathCall(expression) || isOptionalQuery(expression);
    if (!allowed) raw.push(expression);
    before += literal.text;
  }
  return raw;
}

/** What is wrong with the first argument of `this.request(...)`. */
function rawInRequest(path: ts.Expression): ts.Node[] {
  if (ts.isStringLiteralLike(path) || isPathCall(path)) return [];
  return ts.isTemplateExpression(path) ? rawParts(path) : [path];
}

function isRequest(node: ts.Node): node is ts.CallExpression {
  return (
    ts.isCallExpression(node) && node.expression.getText() === 'this.request'
  );
}

function rawIn(node: ts.Node): ts.Node[] {
  if (isRequest(node)) return rawInRequest(node.arguments[0]);
  if (ts.isTemplateExpression(node) && PATH_START.test(node.head.text)) {
    return rawParts(node);
  }
  if (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
    ts.isStringLiteralLike(node.left) &&
    PATH_START.test(node.left.text)
  ) {
    return [node];
  }
  return [];
}

function scan(file: string, source: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const offences = new Set<string>();
  let requests = 0;
  const visit = (node: ts.Node): void => {
    if (isRequest(node)) requests += 1;
    for (const raw of rawIn(node)) {
      const { line } = tree.getLineAndCharacterOfPosition(raw.getStart());
      offences.add(`${file}:${line + 1}: ${raw.getText()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return { offences: [...offences], requests };
}

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split('\\').join('/'))
  .filter((file) => file.endsWith('.ts') && !file.includes('__tests__/'))
  .map((file) => ({ file, source: readFileSync(join(SRC, file), 'utf8') }));

describe('every id in a backend path goes through pathId (ENG-11453)', () => {
  it.each([
    'this.request(`/enrolled-files/${fileMsId}`);',
    'this.request<T>(`/reviews/${pathId(a)}/x/${b}`);',
    'this.request(`/teams/${encodeURIComponent(teamId)}`);',
    'this.request(`${prefix}/teams`);',
    'this.request(path);',
    'this.request("/teams/" + teamId);',
    'const path = `/teams/${teamId}`;',
    'const path = "/teams/" + teamId;',
    'this.request(`/docs/page?id=${id}`);',
    'this.request(`/docs${id ? `/${id}` : ""}`);',
    // A caller's text under a name that elsewhere holds a URLSearchParams.
    'const f = (query: string) => this.request(`/docs/search?q=${query}`);',
    'const f = (query: string) => this.request(`/docs/search?${query}`);',
    'const f = (qs: string) => this.request(`/docs${qs ? `?${qs}` : ""}`);',
    'const g = () => { const qs = new URLSearchParams(); }; const f = (qs: string) => this.request(`/docs?${qs}`);',
  ])('reports the planted %s', (planted) => {
    expect(scan('plant.ts', planted).offences).toHaveLength(1);
  });

  it.each([
    'this.request("/users/me");',
    'this.request(`/teams/${pathId(teamId)}`);',
    'this.request(`${erpLinksPath(id)}/links/${pathId(linkId)}?limit=100`);',
    'const params = new URLSearchParams({ id }); this.request(`/docs/page?${params.toString()}`);',
    'const query = new URLSearchParams(); const qs = query.toString(); this.request(`/x/browse${qs ? `?${qs}` : ""}`);',
    'this.request(`/docs/page?id=${encodeURIComponent(id)}`);',
  ])('allows %s', (allowed) => {
    expect(scan('plant.ts', allowed).offences).toEqual([]);
  });

  it('finds no raw id in the package', () => {
    expect(files.flatMap(({ file, source }) => scan(file, source).offences)).toEqual([]);
  });

  it('read the client it polices', () => {
    const client = files.find(({ file }) => file === 'api-client.ts');
    expect(scan('api-client.ts', client?.source ?? '').requests).toBeGreaterThan(40);
  });

  it('knows every file that calls fetch', () => {
    const callers = files.filter(({ source }) => /\bfetch(?:Impl)?\(/.test(source));
    // The device grant calls two fixed paths and takes no id.
    expect(new Set(callers.map(({ file }) => file))).toEqual(
      new Set(['api-client.ts', 'auth/device-grant-client.ts']),
    );
  });
});
