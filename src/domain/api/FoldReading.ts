import type { OpticValue } from './OpticValue.ts';
import { snapshotReadingValue, isReadingValue } from './ReadingValueRuntime.ts';
import OpticQuestionError from '../errors/OpticQuestionError.ts';

/** The observer's emission after one projected trace. */
export default class FoldReading {
  readonly value: OpticValue;

  constructor(value: OpticValue) {
    if (!isReadingValue(value)) { throw new OpticQuestionError('Invalid structural observer emission'); }
    this.value = snapshotReadingValue(value);
    Object.freeze(this);
  }
}
