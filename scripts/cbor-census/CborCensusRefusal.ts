/** Why a census file cannot be read. */
export default class CborCensusRefusal {
  readonly reason: string;

  constructor(reason: string) {
    this.reason = reason;
    Object.freeze(this);
  }
}
