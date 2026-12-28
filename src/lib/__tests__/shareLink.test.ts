import { describe, expect, it } from 'vitest';
import {
  buildReadOnlyShareUrl,
  decodeReadOnlyShareToken,
  encodeReadOnlyShareToken
} from '../shareLink';

describe('shareLink', () => {
  it('round-trips read-only share tokens safely', () => {
    const token = encodeReadOnlyShareToken({
      fileId: 'file-123',
      title: 'Q4 Budget.xlsx',
      version: 4,
      summary: 'Updated total revenue cell E14.'
    });
    const decoded = decodeReadOnlyShareToken(token);
    expect(decoded).toEqual({
      fileId: 'file-123',
      title: 'Q4 Budget.xlsx',
      version: 4,
      summary: 'Updated total revenue cell E14.'
    });
  });

  it('rejects malformed tokens and builds clean share URLs', () => {
    expect(decodeReadOnlyShareToken('not-valid-base64!!!')).toBeNull();
    const url = buildReadOnlyShareUrl('https://doc-watch.vercel.app/', {
      fileId: 'f1',
      title: 'Spec',
      version: 2
    });
    expect(url).toMatch(/^https:\/\/doc-watch\.vercel\.app\/\?share=/);
  });
});
