import ContentAttachment from './ContentAttachment.ts';
import ContentOwner from './ContentOwner.ts';
import OpticError from '../errors/OpticError.ts';
import { freezePlurality, type Plurality } from './PluralityRuntime.ts';

/** The captured attachment for one owner. A null attachment records absence. */
export default class OpticContentReading {
  readonly owner: ContentOwner;
  readonly attachment: ContentAttachment | null;
  readonly plurality: readonly Plurality[];

  constructor(owner: ContentOwner, attachment: ContentAttachment | null, plurality: readonly Plurality[]) {
    if (!(owner instanceof ContentOwner) || !(attachment === null || attachment instanceof ContentAttachment)) {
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
