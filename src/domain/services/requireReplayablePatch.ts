import SchemaUnsupportedError from '../errors/SchemaUnsupportedError.ts';

/** The patch schema that no supported runtime writes or replays. */
const RETIRED_PATCH_SCHEMA = 1;

/** What a patch commit states about its patch, before the payload is read. */
type PatchHeader = Readonly<{ schema: number; graph: string; writer: string; lamport: number }>;

/** Answers whether a patch commit names the retired schema. */
export function isRetiredPatchSchema(schema: number): boolean {
  return schema === RETIRED_PATCH_SCHEMA;
}

/**
 * Refuses a replay that reaches a retired patch (#1433).
 *
 * The boundary at open reads only the writer tips, so a retired patch behind a newer tip
 * passes it. Each replay therefore checks every patch commit before it reads the payload:
 * a decoded payload does not keep its schema, so nothing after the read can tell.
 */
export default function requireReplayablePatch({ schema, graph, writer, lamport }: PatchHeader): void {
  if (isRetiredPatchSchema(schema)) {
    throw new SchemaUnsupportedError(
      `Cannot replay retired patch history: patch ${String(lamport)} of writer ${writer} has schema ${String(schema)}, which this release does not read.`,
      { context: { graph, writer, lamport, schema } },
    );
  }
}
