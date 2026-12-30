import WarpError from './WarpError.ts';

/** Where a shallow clone stops: the last commit it has, and the parent it does not have. */
export type HistoryCut = Readonly<{
  readonly commit: string;
  readonly parent: string;
  /** A ref whose history holds the cut, or null when no ref of the namespace holds it. */
  readonly ref: string | null;
}>;

/**
 * A read reached the cut of a shallow clone, so it would answer from a part of the
 * history (#1677). `repair` is the command that fetches the rest. Its empty `--refmap`
 * stops Git from also updating the refs that the configured refspecs of the remote map: a
 * refspec with `+` would move a writer ref back over patches that were not pushed.
 */
export default class ShallowHistoryError extends WarpError {
  static readonly E_SHALLOW_HISTORY = 'E_SHALLOW_HISTORY';

  readonly cut: HistoryCut;
  readonly repair: string;

  constructor(cut: HistoryCut) {
    const repair = `git fetch --unshallow --refmap= <remote> ${cut.ref ?? '<ref>'}`;
    super(
      `This repository is a shallow clone. The history of ${cut.ref ?? 'a WARP ref'} is cut at commit ${cut.commit}, `
        + `whose parent ${cut.parent} was not fetched. Run "${repair}", then try again.`,
      ShallowHistoryError.E_SHALLOW_HISTORY,
      { context: { commit: cut.commit, parent: cut.parent, ref: cut.ref, repair } },
    );
    this.cut = Object.freeze({ ...cut });
    this.repair = repair;
  }
}
