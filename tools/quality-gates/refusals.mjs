/**
 * Native suppressions the SP02 gates refuse — ENG-10142 review finding F4, plan 131 (static quality gates)
 * DESIGN D1: no inline ignores, because none of them fails when its entry goes stale. Each function returns
 * hits; the gate prints each as an IGNORE line and fails with reason=ignore.
 *
 * These read TEXT, not syntax: a marker inside a string literal counts too. Today the repository holds none
 * of the refused forms, so that costs nothing; a false hit names its file and line.
 *
 * - ESLint: a directive comment (`eslint-disable`, `-line`, `-next-line`) that names no rule (blanket) or
 *   names `no-empty` or a `sonarjs/` rule, and an inline config comment (`eslint <rule>: ...`) naming one
 *   of those. Directives naming any other rule are not refused (about 1,070 exist in src/ today).
 * - type-coverage: `type-coverage:ignore-line` and `type-coverage:ignore-next-line`, which count an `any`
 *   as typed (type-coverage-core 2.31.2 dist/ignore.js), and a `typeCoverage` key in package.json, which
 *   type-coverage reads as options such as ignoreFiles and ignoreCatch (type-coverage dist/index.js
 *   `getTarget`).
 * - knip: the public and beta JSDoc tags, which knip hides by default; in knip.json any key that drops
 *   findings (`ignore*`, `rules`, `exclude`, `include`, `tags`, `project`) or a negated `!` pattern; a
 *   top-level `knip` key in package.json, which knip MERGES under knip.json (knip dist/util/create-options.js
 *   `Object.assign({}, manifest.knip, ...)`); and any other knip config file.
 */
const DIRECTIVE = /(\/\/|\/\*)\s*(eslint-disable-next-line|eslint-disable-line|eslint-disable|eslint)(?=\s|\*\/|$)(.*)$/;
const REFUSED_RULE = (rule) => rule === 'no-empty' || rule.startsWith('sonarjs/');

/** The rule names a directive's text names: up to `*` `/`, before a ` -- description`. */
function directiveRules(kind, rest, isInlineConfig) {
  let body = kind === '/*' ? rest.split('*/')[0] : rest;
  body = body.split(/\s-{2,}\s/)[0];
  if (isInlineConfig) return [...body.matchAll(/([@\w][\w@/.-]*)\s*:/g)].map((m) => m[1]);
  return body
    .split(',')
    .map((rule) => rule.trim().split(/\s+/)[0])
    .filter(Boolean);
}

/** [{ line, what }] for each refused ESLint directive or inline config comment in `text`. */
export function eslintDirectiveHits(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    const found = line.match(DIRECTIVE);
    if (!found) return;
    const [, kind, directive, rest] = found;
    const inlineConfig = directive === 'eslint';
    const rules = directiveRules(kind, rest, inlineConfig);
    if (!inlineConfig && rules.length === 0) {
      hits.push({ line: i + 1, what: `${directive} naming no rule (blanket)` });
      return;
    }
    const refused = rules.filter(REFUSED_RULE);
    if (refused.length) hits.push({ line: i + 1, what: `${directive} ${refused.join(', ')}` });
  });
  return hits;
}

/** [{ line, what }] for each type-coverage ignore marker in `text`. */
export function typeCoverageHits(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    const found = line.match(/type-coverage:ignore-(?:next-)?line/);
    if (found) hits.push({ line: i + 1, what: found[0] });
  });
  return hits;
}

/** [{ line, what }] for each JSDoc line carrying a tag knip hides by default. */
export function knipTagHits(text) {
  const hits = [];
  text.split('\n').forEach((line, i) => {
    const trimmed = line.trim();
    if (!/^(\/\*\*|\*)/.test(trimmed)) return;
    const found = trimmed.match(/(?:^|[\s*{])@(public|beta)\b/);
    if (found) hits.push({ line: i + 1, what: `JSDoc tag @${found[1]}` });
  });
  return hits;
}

const KNIP_DROPS = new Set(['rules', 'exclude', 'include', 'tags', 'project']);

/** Every key path in a knip config object that drops findings, and every negated pattern. */
export function knipConfigHits(config, at = 'knip.json') {
  const hits = [];
  const walk = (value, path) => {
    if (typeof value === 'string') {
      if (value.startsWith('!')) hits.push(`${path} negated pattern ${JSON.stringify(value)}`);
    } else if (Array.isArray(value)) {
      value.forEach((item, i) => walk(item, `${path}[${i}]`));
    } else if (value && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        const at = /^[A-Za-z_$][\w$-]*$/.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`;
        if (/^ignore/i.test(key) || KNIP_DROPS.has(key)) hits.push(at);
        walk(inner, at);
      }
    }
  };
  walk(config, at);
  return hits;
}

/**
 * JSON with `//` and `/* *\/` comments, as knip reads knip.json. Comment markers inside strings are kept,
 * which a regex would not do: `"src/**\/*.ts"` holds both. Throws on anything JSON.parse rejects.
 */
export function parseJsonc(text) {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw new Error('unterminated block comment');
      i = end + 1;
    } else {
      out += ch;
    }
  }
  return JSON.parse(out);
}

/** IGNORE lines for `check(text)` over each file; `read` returns a file's text. */
export function scanFiles(files, check, read) {
  const lines = [];
  for (const file of files) {
    for (const { line, what } of check(read(file))) lines.push(`IGNORE ${file}:${line} ${what}`);
  }
  return lines;
}
