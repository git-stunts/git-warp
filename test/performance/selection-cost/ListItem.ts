/** The item at `index` of `items`, refusing an index the list does not have. */
export default function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new RangeError(`No item at ${String(index)} of ${String(items.length)}`);
  }
  return item;
}
