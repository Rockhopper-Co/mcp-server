/**
 * VENDORED unchanged into backend, frontend, addin, admin, identity, mcp-gateway and mcp-server; backend's
 * copy is canonical. ENG-10151, plan 131 (static quality gates) SP11.
 *
 * Each gate calls saveFindings(name, text) with the raw output of the tool it ran. With REVIEWDOG_FINDINGS_DIR
 * unset (every local run) it does nothing. In CI the cheap job sets it, and tools/reviewdog/rdjsonl.mjs turns
 * what was saved into reviewdog's input. A failed write is printed and never fails the gate: reviewdog is
 * advice on a pull request, not a check.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function saveFindings(name, text) {
  const dir = process.env.REVIEWDOG_FINDINGS_DIR;
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), text);
  } catch (error) {
    console.log(`NOTE reviewdog findings ${name} not saved: ${error.message}`);
  }
}
