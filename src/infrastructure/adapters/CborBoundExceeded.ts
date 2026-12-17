import CborRefusal from './CborRefusal.ts';

/** The bytes are over a decode bound: byte length, nesting depth, item count or container entry count. */
export default class CborBoundExceeded extends CborRefusal {}
