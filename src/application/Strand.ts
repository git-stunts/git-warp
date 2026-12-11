import type ObserverIdentity from '../domain/api/ObserverIdentity.ts';
import type OpticObservation from '../domain/api/OpticObservation.ts';
import { requireStrandId } from '../domain/crdt/StrandId.ts';
import { bindObservedRead, type ObservedReadRequest } from './ObservedReadRuntime.ts';
import ObservedStrand from './ObservedStrand.ts';

type StrandRead = (request: ObservedReadRequest & { readonly strandId: string }) => Promise<OpticObservation>;

/** A strand issued by composition for an immutable overlay. */
export default class Strand {
  readonly #id: string;
  readonly #read: StrandRead;

  constructor(strandId: string, read: StrandRead) {
    this.#id = requireStrandId(strandId);
    this.#read = read;
    Object.freeze(this);
  }

  forObserver(observer: ObserverIdentity): ObservedStrand {
    const view = new ObservedStrand(observer);
    bindObservedRead(view, request => this.#read({ ...request, strandId: this.#id }));
    return view;
  }
}
