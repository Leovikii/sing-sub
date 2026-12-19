import { describe, expect, it } from 'vitest';
import { reconcileOrder } from '../../src-react/components/entity-order';

describe('browser display order', () => {
  it('keeps surviving choices, removes duplicates/deletions, and appends new items', () => {
    expect(reconcileOrder(['a', 'b', 'c'], ['b', 'deleted', 'b', 'a'])).toEqual(['b', 'a', 'c']);
  });
});
