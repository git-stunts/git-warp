import type ObserverIdentity from '../domain/api/ObserverIdentity.ts';
import type OpticObservation from '../domain/api/OpticObservation.ts';
import type OpticQuestion from '../domain/api/OpticQuestion.ts';
import type PageContinuation from '../domain/api/PageContinuation.ts';
import type Purpose from '../domain/api/Purpose.ts';
import type ReadBudget from '../domain/api/ReadBudget.ts';
import OpticError from '../domain/errors/OpticError.ts';
import type ObservedStrand from './ObservedStrand.ts';
import type ObservedWarp from './ObservedWarp.ts';

/** A question `OpticQuery` built and checked. */
export type ObservedQuestion = {
  readonly purpose: Purpose;
  readonly budget: ReadBudget | null;
  readonly question: OpticQuestion;
  readonly continuation?: PageContinuation | null;
};

export type ObservedReadRequest = ObservedQuestion & { readonly observer: ObserverIdentity };
export type ObservedReadBackend = (request: ObservedReadRequest) => Promise<OpticObservation>;
export type ObservedView = ObservedWarp | ObservedStrand;

const BACKENDS = new WeakMap<ObservedView, ObservedReadBackend>();

/** Binds an issued view to the read path for its Warp or Strand. */
export function bindObservedRead(view: ObservedView, backend: ObservedReadBackend): void {
  BACKENDS.set(view, backend);
}

/** Runs a checked question as the view's observer. The observer always comes from the view. */
export async function askObservedRead(view: ObservedView, asked: ObservedQuestion): Promise<OpticObservation> {
  const backend = BACKENDS.get(view);
  if (backend === undefined) {
    throw new OpticError('Optic requires a handle from forObserver', { code: 'E_OPTIC_VIEW' });
  }
  return await backend({ observer: view.observer, purpose: asked.purpose, budget: asked.budget, question: asked.question, continuation: asked.continuation ?? null });
}
