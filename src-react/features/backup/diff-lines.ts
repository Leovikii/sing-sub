export function diffLines(before?: string, after?: string): (string | number)[] {
  if (before === after) return [];
  const left = before?.trimEnd().split('\n') ?? [];
  const right = after?.trimEnd().split('\n') ?? [];
  const lines: (string | number)[] = [];
  // Anchor the common tail even when an insertion exceeds the lookahead.
  let endA = left.length, endB = right.length;
  while (endA && endB && left[endA - 1] === right[endB - 1]) { endA--; endB--; }
  let a = 0, b = 0;
  while (a < left.length || b < right.length) {
    if (a === endA && b < endB) { lines.push('+ ' + right[b++]); continue; }
    if (b === endB && a < endA) { lines.push('- ' + left[a++]); continue; }
    if (left[a] === right[b]) {
      const start = a;
      const limit = a < endA ? Math.min(endA - a, endB - b) : left.length - a;
      while (a - start < limit && left[a] === right[b]) { a++; b++; }
      const leading = lines.length ? Math.min(3, a - start) : 0;
      const trailing = a < left.length || b < right.length ? Math.min(3, a - start - leading) : 0;
      for (let i = start; i < start + leading; i++) lines.push('  ' + left[i]);
      const hidden = a - start - leading - trailing;
      if (hidden) lines.push(hidden);
      for (let i = a - trailing; i < a; i++) lines.push('  ' + left[i]);
      continue;
    }
    // Bound lookahead even for unrelated multi-megabyte templates.
    const added = right.slice(b, b + 32).indexOf(left[a]);
    const removed = left.slice(a, a + 32).indexOf(right[b]);
    if (added > 0 && (removed < 0 || added < removed)) lines.push('+ ' + right[b++]);
    else if (removed > 0) lines.push('- ' + left[a++]);
    else {
      if (a < left.length) lines.push('- ' + left[a++]);
      if (b < right.length) lines.push('+ ' + right[b++]);
    }
  }
  return lines;
}
