import ObserverIdentity from '../domain/api/ObserverIdentity.ts';
import OpticError from '../domain/errors/OpticError.ts';

/** A view of one issued Strand as one observer. Each read still requires a grant. */
export default class ObservedStrand {
  readonly observer: ObserverIdentity;

  constructor(observer: ObserverIdentity) {
    if (!(observer instanceof ObserverIdentity)) { throw new OpticError('ObservedStrand requires an ObserverIdentity'); }
    this.observer = observer;
    Object.freeze(this);
  }
}
