import ConeObstruction from './ConeObstruction.ts';

/** The seed and available writer history did not reproduce the exact authorized frontier. */
export default class ConeCapturedBasisObstruction extends ConeObstruction {
  readonly code = 'E_CONE_CAPTURED_BASIS';

  constructor() {
    super();
    Object.freeze(this);
  }

  describe(): string {
    return 'The authorized basis could not be reconstructed';
  }
}
