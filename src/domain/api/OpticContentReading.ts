import ContentAttachment from './ContentAttachment.ts';
import type OpticObservation from './OpticObservation.ts';
import ContentOwner from './ContentOwner.ts';
import OpticError from '../errors/OpticError.ts';
import { freezePlurality, type Plurality } from './PluralityRuntime.ts';

/** The captured attachment for one owner. A null attachment records absence. */
export default class OpticContentReading {
  readonly owner: ContentOwner;
  readonly attachment: ContentAttachment<OpticObservation<Uint8Array>> | null;
  readonly plurality: readonly Plurality[];

  constructor(owner: ContentOwner, attachment: ContentAttachment<OpticObservation<Uint8Array>> | null, plurality: readonly Plurality[]) {
    if (!validFields(owner, attachment)) {
      throw new OpticError('A content reading needs a validated owner and attachment');
    }
    if (attachment !== null && !owner.matches(attachment.owner)) {
      throw new OpticError('The attachment belongs to a different owner');
    }
    this.owner = owner;
    this.attachment = attachment;
    this.plurality = freezePlurality(plurality);
    Object.freeze(this);
  }
}

function validFields(owner: ContentOwner, attachment: ContentAttachment<OpticObservation<Uint8Array>> | null): boolean {
  return owner instanceof ContentOwner && (attachment === null || attachment instanceof ContentAttachment);
}
