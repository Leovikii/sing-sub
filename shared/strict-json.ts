// JSON.parse validates syntax; this token walk additionally rejects duplicate raw keys,
// including equivalent escaped names, before any data can be silently overwritten.
export function parseStrictJson(source: string): unknown {
  const result: unknown = JSON.parse(source);
  const tokenPattern = /"(?:[^"\\]|\\.)*"|[{}[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g;
  const stack: Array<{ keys?: Set<string>; expectingKey: boolean }> = [];
  for (let match: RegExpExecArray | null; (match = tokenPattern.exec(source)); ) {
    const token = match[0];
    if (stack.length > 128) throw new Error('JSON nesting limit');
    if (token === '{' || token === '[') stack.push({ keys: token === '{' ? new Set() : undefined, expectingKey: token === '{' });
    else if (token === '}' || token === ']') stack.pop();
    else {
      if (/^[-0-9]/.test(token) && !Number.isFinite(Number(token))) throw new Error('Non-finite number');
      const frame = stack[stack.length - 1];
      if (!frame?.keys) continue;
      if (token === ',') frame.expectingKey = true;
      else if (frame.expectingKey && token.startsWith('"')) {
        const key = JSON.parse(token) as string;
        if (frame.keys.has(key)) throw new Error(`Duplicate JSON key: ${key}`);
        frame.keys.add(key); frame.expectingKey = false;
      }
    }
  }
  return result;
}
