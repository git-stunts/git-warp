import WarpError, { type WarpErrorOptions } from './WarpError.ts';

type SyncErrorOptions = WarpErrorOptions & {
  readonly cause?: Error | undefined;
};

/**
 * Error class for sync transport and replication operations.
 *
 * ## Error Codes
 *
 * | Code | Description |
 * |------|-------------|
 * | `E_SYNC_REMOTE_URL` | Invalid or unsupported remote URL |
 * | `E_SYNC_NETWORK` | Network-level failure |
 * | `E_SYNC_TIMEOUT` | Sync request exceeded timeout |
 * | `E_SYNC_REMOTE` | Remote server returned a 5xx error |
 * | `E_SYNC_PROTOCOL` | Protocol violation: 4xx, invalid JSON, or malformed response |
 * | `E_SYNC_RESPONSE_TOO_LARGE` | Response body exceeds the client's limit; refused before it is parsed |
 * | `E_SYNC_CLIENT_OPTION_INVALID` | The HTTP client was given an invalid response limit |
 * | `E_SYNC_HTTP_CLIENT_REQUIRED` | An HTTP sync started on a runtime with no HTTP client. An open that gets a malformed client, or none from an installed resolver, gives a `WarpError` with this code |
 * | `E_SYNC_OPERATION_POLICY_REQUIRED` | A sync started on a runtime with no operation policy. An open refuses a malformed or missing policy in the same way |
 * | `E_SYNC_PAYLOAD_INVALID` | Sync payload failed shape/resource-limit validation (B64) |
 * | `E_SYNC_DIVERGENCE` | Writer chains have diverged (no common ancestor) |
 * | `SYNC_ERROR` | Generic/default sync error |
 */
export default class SyncError extends WarpError {
  declare cause: Error | undefined;

  constructor(message: string, options: SyncErrorOptions = {}) {
    super(message, 'SYNC_ERROR', options);
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}
