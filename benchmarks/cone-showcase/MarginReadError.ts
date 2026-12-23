/** A margins read saw a neighbourhood stream that breaks the showcase's read contract. */
export default class MarginReadError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'MarginReadError';
  }
}
