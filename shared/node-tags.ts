export function createTagAllocator(existing: Iterable<string> = []) {
  const used = new Set(existing);
  const counts = new Map<string, number>();
  return (name: string) => {
    let index = counts.get(name) ?? 1;
    let tag = name;
    while (used.has(tag)) tag = name + ' (' + ++index + ')';
    used.add(tag);
    counts.set(name, index);
    return tag;
  };
}
