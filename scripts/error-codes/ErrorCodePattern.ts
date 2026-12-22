/**
 * The shape of an error code: upper-case words joined by underscores, for
 * example `E_STRAND_CORRUPT` or `NO_PATH`. A single word such as `ENOENT` is a
 * host error code that `src/` compares against, not a code it emits.
 */
const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;

export default ERROR_CODE_PATTERN;
