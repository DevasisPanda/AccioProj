import {describe, it, expect} from 'vitest';
import {actualBucket,scorePick} from '../../apps/server/src/predictions/index.js';
import type {Bucket} from '@krikbuzz/contracts';

describe('PRED-2 prediction arithmetic', () => {
  it('includes each edge and the full nine-cell matrix', () => {
    expect([0,5,6,10,11,23].map(actualBucket)).toEqual(['0-5','0-5','6-10','6-10','11+','11+']);
    const buckets: Bucket[] = ['0-5','6-10','11+'];
    expect(buckets.map(pick => buckets.map(actual => scorePick(pick,actual)))).toEqual([[10,3,0],[3,10,3],[0,3,10]]);
  });
});
