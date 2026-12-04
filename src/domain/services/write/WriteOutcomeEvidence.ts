/**
 * What checking a finalized write outcome against custody and the writer's chain showed (#1074
 * review F-11): the evidence establishes the outcome, or could not be read. A contradiction is
 * neither: it rejects with `WriteOutcomeEvidenceMismatchError`. While evidence is unavailable,
 * `commit` names the attempt's publication only when the chain verified it.
 */
export default class WriteOutcomeEvidence {
  static readonly ESTABLISHED = new WriteOutcomeEvidence({ established: true, commit: null });

  readonly established: boolean;
  readonly commit: string | null;

  private constructor(fields: { readonly established: boolean; readonly commit: string | null }) {
    this.established = fields.established;
    this.commit = fields.commit;
    Object.freeze(this);
  }

  /** The evidence could not be read, which is not evidence either way. */
  static unavailable(commit: string | null): WriteOutcomeEvidence {
    return new WriteOutcomeEvidence({ established: false, commit });
  }
}
