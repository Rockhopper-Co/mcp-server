/** Who is driving this client: the stdio server, or mcp-gateway. */
export type StrictSurface = 'mcp' | 'gateway';

/**
 * ENG-11115 — which surfaces ask the backend to refuse a write that has a field
 * it does not know (`X-Strict-Fields: 1`), instead of saving the rest.
 *
 * Rollout order, in code on purpose: no setting changes it. Turn one on only
 * when the backend's `validation.dropped_fields` log has no line for that
 * surface over at least one full day of normal use. The log
 * calls `mcp` `mcp-server`, and `gateway` `mcp-gateway`. A surface that still sends
 * an extra field would have that write refused every time.
 */
export const STRICT_SURFACES: Readonly<Record<StrictSurface, boolean>> = {
  mcp: false,
  gateway: false,
};
