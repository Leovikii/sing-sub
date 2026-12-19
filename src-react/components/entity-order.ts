export function reconcileOrder(items: string[], preferred: string[]): string[] {
  const available = new Set(items);
  return [...new Set([...preferred.filter(id => available.has(id)), ...items])];
}
