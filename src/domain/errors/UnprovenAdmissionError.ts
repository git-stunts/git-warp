import WarpError from './WarpError.ts';

/** The retained admission index cannot prove what happened at this writer position. */
export default class UnprovenAdmissionError extends WarpError {}
