import { describe, expect, it } from 'vitest';
import { isPreviewStage } from './stage.js';

describe('isPreviewStage', () => {
  it('requires both the preview stage and the preview table', () => {
    expect(
      isPreviewStage({ LOCKS_STAGE: 'preview', TABLE_NAME: 'locks-preview' }),
    ).toBe(true);
    expect(
      isPreviewStage({ LOCKS_STAGE: 'preview', TABLE_NAME: 'locks' }),
    ).toBe(false);
    expect(
      isPreviewStage({ LOCKS_STAGE: 'production', TABLE_NAME: 'locks-preview' }),
    ).toBe(false);
    expect(isPreviewStage({ TABLE_NAME: 'locks' })).toBe(false);
  });
});
