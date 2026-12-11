import { propValueFromSnapshot } from '../services/state/StateReaderContext.ts';
import OpticQuestionError from '../errors/OpticQuestionError.ts';
import { isReadingValue, snapshotReadingValue } from './ReadingValueRuntime.ts';
import ConcurrentValue from './ConcurrentValue.ts';
import OpticReading from './OpticReading.ts';
import type { OpticValue } from './OpticValue.ts';
import RegisterPlurality from './RegisterPlurality.ts';

/** Apply the witness to each disclosed register value while retaining the conflict evidence. */
export default function projectWitnessReading(reading: OpticReading, decode: (value: OpticValue) => OpticValue): OpticReading {
  const project = (value: OpticValue) => {
    const projected = decode(value);
    if (!isReadingValue(projected)) { throw new OpticQuestionError('Invalid property witness emission'); }
    return snapshotReadingValue(projected);
  };
  const value = reading.present ? project(reading.value) : null;
  const plurality = reading.plurality.map(conflict => {
    if (!(conflict instanceof RegisterPlurality)) { return conflict; }
    const winnerValue = reading.present ? value : project(conflict.winner.value);
    const winner = new ConcurrentValue({ writer: conflict.winner.writer, value: propValueFromSnapshot(winnerValue) });
    const siblings = conflict.siblings.map(sibling => new ConcurrentValue({
      writer: sibling.writer, value: propValueFromSnapshot(project(sibling.value)),
    }));
    return new RegisterPlurality({ ...conflict, winner, siblings });
  });
  return new OpticReading({ ...reading, value, plurality });
}
