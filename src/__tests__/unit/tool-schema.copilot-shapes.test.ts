import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  PAT_CAPABILITIES,
  registeredToolsForCapabilities,
} from '../../capabilities.js';
import { CATALOGUE_SCOPES, captureCatalogue } from '../goldens/tool-catalogue.js';

/**
 * ENG-5892 — Copilot Studio's MCP troubleshooting page documents a
 * `System.FormatException` when a tool input schema carries a NUMERIC
 * `exclusiveMinimum` (it expects the draft-4 Boolean), and lists a `type`
 * array and `$ref` as the other shapes it cannot read. Zod renders
 * `.positive()` as `exclusiveMinimum: 0`; `.min(1)` renders `minimum: 1` and
 * accepts exactly the same integers.
 *
 * The schemas are the ones `tools/list` actually sends (captured over the real
 * protocol), walked to every depth: the reviewer id sits under
 * `items.anyOf[0]`, so a top-level scan would miss it.
 */

interface Offence {
  path: string;
  shape: string;
}

const isRecord = (node: unknown): node is Record<string, unknown> =>
  node !== null && typeof node === 'object';

/** Every Copilot-breaking shape in one schema, plus how many nodes were read. */
function findOffences(schema: unknown): { offences: Offence[]; nodes: number } {
  const offences: Offence[] = [];
  let nodes = 0;
  const walk = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      const children: readonly unknown[] = node;
      children.forEach((child, i) => walk(child, `${path}[${i}]`));
      return;
    }
    if (!isRecord(node)) return;
    nodes += 1;
    for (const [key, value] of Object.entries(node)) {
      const at = `${path}.${key}`;
      if (key === 'exclusiveMinimum' && typeof value === 'number') {
        offences.push({ path: at, shape: 'numeric exclusiveMinimum' });
      }
      if (key === 'exclusiveMaximum' && typeof value === 'number') {
        offences.push({ path: at, shape: 'numeric exclusiveMaximum' });
      }
      if (key === 'type' && Array.isArray(value)) {
        offences.push({ path: at, shape: 'type array' });
      }
      if (key === '$ref') offences.push({ path: at, shape: '$ref' });
      walk(value, at);
    }
  };
  walk(schema, '$');
  return { offences, nodes };
}

beforeAll(() => {
  vi.stubGlobal('fetch', () => {
    throw new Error('tools/list capture issued a request');
  });
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('published input schemas carry no shape Copilot Studio crashes on', () => {
  it('the read-write list holds every write tool (positive control)', async () => {
    const names = (await captureCatalogue(CATALOGUE_SCOPES['read-write'])).map(
      (tool) => tool.name,
    );
    for (const name of registeredToolsForCapabilities(PAT_CAPABILITIES)) {
      expect(names).toContain(name);
    }
    expect(names).toEqual(
      expect.arrayContaining([
        'add_comment',
        'reply_to_comment',
        'create_review_request',
      ]),
    );
  });

  it.each(Object.keys(CATALOGUE_SCOPES))('%s', async (scope) => {
    const tools = await captureCatalogue(CATALOGUE_SCOPES[scope]);
    expect(tools.length).toBeGreaterThan(0);
    const found = tools.flatMap((tool) =>
      findOffences(tool.inputSchema).offences.map(
        (o) => `${tool.name} ${o.path}: ${o.shape}`,
      ),
    );
    expect(found).toEqual([]);
  });

  it('the walker finds each shape at any depth (it is not blind)', () => {
    const planted = {
      type: 'object',
      properties: {
        a: { type: 'integer', exclusiveMinimum: 0 },
        b: { type: ['string', 'null'] },
        c: { items: { anyOf: [{ exclusiveMaximum: 9 }, { $ref: '#/x' }] } },
        ok: { type: 'integer', minimum: 1, exclusiveMinimum: true },
      },
    };
    const { offences, nodes } = findOffences(planted);
    expect(nodes).toBeGreaterThan(5);
    expect(offences).toEqual([
      { path: '$.properties.a.exclusiveMinimum', shape: 'numeric exclusiveMinimum' },
      { path: '$.properties.b.type', shape: 'type array' },
      {
        path: '$.properties.c.items.anyOf[0].exclusiveMaximum',
        shape: 'numeric exclusiveMaximum',
      },
      { path: '$.properties.c.items.anyOf[1].$ref', shape: '$ref' },
    ]);
  });
});
