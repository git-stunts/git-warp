import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';

/**
 * The shipped read policy between Warp and its access port. It kept traversal modes closed until
 * their accounting was shown to be independent of hidden adjacency (#1437). Every mode is open
 * now, so it returns the port's decision unchanged.
 */
export default async function authorizeWarpRead(access: WarpAccessPort, request: WarpReadRequest): ReturnType<WarpAccessPort['authorizeRead']> {
  return await access.authorizeRead(request);
}
