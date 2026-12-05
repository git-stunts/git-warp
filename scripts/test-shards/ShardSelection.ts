// SPDX-License-Identifier: Apache-2.0

const SELECTION = /^([1-9]\d*)\/([1-9]\d*)$/u;

/** One shard of a CI test lane: shard `index` of `count`, counted from 1. */
export default class ShardSelection {
  readonly index: number;
  readonly count: number;

  constructor(index: number, count: number) {
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(index) || index < 1 || index > count) {
      throw new Error(`shard-selection: invalid shard ${String(index)}/${String(count)}`);
    }
    this.index = index;
    this.count = count;
    Object.freeze(this);
  }

  /** The selection that `text` names in the form `<index>/<count>`, or a refusal. */
  static parse(text: string | undefined): ShardSelection {
    const match = SELECTION.exec(text ?? '');
    if (match === null) throw new Error(`shard-selection: expected <index>/<count>, received ${text ?? 'nothing'}`);
    return new ShardSelection(Number(match[1]), Number(match[2]));
  }

  toString(): string {
    return `${String(this.index)}/${String(this.count)}`;
  }
}
