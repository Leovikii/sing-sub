export function assetName(path: string): string {
  return (path.split('/').pop() ?? path).replace(/\.json$/, '');
}
