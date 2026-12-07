import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../api/WarpTraversalReadGrant.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';

/** The shipped read policy keeps positive-depth traversal closed until its accounting is independent of hidden adjacency. */
export default async function authorizeWarpRead(access: WarpAccessPort, request: WarpReadRequest): ReturnType<WarpAccessPort['authorizeRead']> {
  const decision = await access.authorizeRead(request);
  return decision instanceof WarpTraversalReadGrant && request.aperture !== null && request.aperture.maxDepth > 0
    ? new WarpAccessDenied('positive-depth traversal is unavailable') : decision;
}
