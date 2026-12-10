import type { ApiRuntimeContext } from '../api/ApiRuntimeContext.ts';
import EntityAdmission from '../api/EntityAdmission.ts';
import type RetainedEntityAdmission from './RetainedEntityAdmission.ts';

/** Projects the same retained birth and ordering key for legacy and paged observations. */
export async function projectEntityAdmission(
  retained: RetainedEntityAdmission,
  position: { readonly occurrenceId: string; readonly ordinal: number },
  createId: ApiRuntimeContext['createOpaqueId'],
): Promise<EntityAdmission> {
  const { occurrenceId, ordinal } = position;
  const orderingKey = await createId('admission', ['entity-admission-inventory-order', ordinal, occurrenceId]);
  return new EntityAdmission({
    occurrenceId, orderingKey, origin: retained.origin, properties: retained.properties, subject: retained.subject,
  });
}
