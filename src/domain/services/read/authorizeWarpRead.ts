import WarpAccessDenied from '../../api/WarpAccessDenied.ts';
import type WarpReadRequest from '../../api/WarpReadRequest.ts';
import WarpTraversalReadGrant from '../../api/WarpTraversalReadGrant.ts';
import type WarpAccessPort from '../../../ports/WarpAccessPort.ts';

/**
 * The shipped read policy keeps a traversal mode closed until its accounting is shown to be
 * independent of hidden adjacency (#1437). Positive-depth traversal under a grant of every label
 * is open. A positive-depth traversal under a grant restricted by edge label is still closed.
 */
export default async function authorizeWarpRead(access: WarpAccessPort, request: WarpReadRequest): ReturnType<WarpAccessPort['authorizeRead']> {
  const decision = await access.authorizeRead(request);
  return decision instanceof WarpTraversalReadGrant && isClosedMode(decision, request)
    ? new WarpAccessDenied('traversal grants restricted by edge label are unavailable') : decision;
}

function isClosedMode(grant: WarpTraversalReadGrant, request: WarpReadRequest): boolean {
  return request.aperture !== null && request.aperture.maxDepth > 0 && grant.aperture.labels.labels !== null;
}
