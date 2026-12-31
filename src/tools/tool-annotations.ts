/**
 * ENG-8021 — the safety hints every tool states, all three explicitly.
 *
 * The MCP spec lets a tool omit any hint and gives each a default, but a host
 * reading an omitted hint has to guess which default the author meant, and
 * OpenAI's connector review rejects a tool that leaves any of the three out.
 * So each one is REQUIRED here: a registration written as
 * `annotations: { ... } satisfies ToolAnnotations` that forgets one is a type
 * error, not a silent default.
 *
 * - `readOnlyHint` — the call changes nothing, in Rockhopper or anywhere else.
 * - `destructiveHint` — as the MCP specification (2025-06-18) defines it:
 *   `true` means the tool may perform destructive updates, `false` that it
 *   performs only additive ones. A tool that changes or removes an existing
 *   record states `true`, whether or not the change can be undone. Always
 *   `false` for a read tool.
 * - `openWorldHint` — the call reaches Microsoft (Graph), Google (Drive) or
 *   Smartsheet rather than only Rockhopper's own stored data.
 *
 * `idempotentHint` stays optional: it only means something for a write.
 *
 * The type does not see a registration that skips `satisfies`; the catalogue
 * test `tool-annotations.explicit.test.ts` reads every tool off `tools/list`
 * in every scope and fails naming the tool that lacks a hint.
 */
export interface ToolAnnotations {
  readonly readOnlyHint: boolean;
  readonly destructiveHint: boolean;
  readonly openWorldHint: boolean;
  readonly idempotentHint?: boolean;
}

/** The three hints a tool must state; the test enumerates exactly these. */
export const REQUIRED_TOOL_HINTS = [
  'readOnlyHint',
  'destructiveHint',
  'openWorldHint',
] as const satisfies readonly (keyof ToolAnnotations)[];
