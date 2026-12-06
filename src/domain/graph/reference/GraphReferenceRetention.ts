/**
 * What a graph reference promises about the child graph's retention (#819).
 *
 * The posture follows from the reference kind and is not stored: an owned
 * reference retains its pinned child through the owner, and a live
 * reference retains nothing, because external reachability is not an owned
 * retention root (docs/topics/structural-attachments.md). #821 enforces it.
 */
export default class GraphReferenceRetention {
  static readonly RETAINED_BY_OWNER: GraphReferenceRetention = new GraphReferenceRetention('retained by owner', { retainsChild: true });
  static readonly NOT_RETAINED: GraphReferenceRetention = new GraphReferenceRetention('not retained', { retainsChild: false });

  readonly description: string;
  readonly retainsChild: boolean;

  private constructor(description: string, posture: { readonly retainsChild: boolean }) {
    this.description = description;
    this.retainsChild = posture.retainsChild;
    Object.freeze(this);
  }
}
