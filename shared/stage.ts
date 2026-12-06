/** Preview stage is on only when both the stage and the table name match. */
export const PREVIEW_STAGE = 'preview';
export const PREVIEW_TABLE_NAME = 'locks-preview';

export function isPreviewStage(env: {
  LOCKS_STAGE?: string;
  TABLE_NAME?: string;
}): boolean {
  return (
    env.LOCKS_STAGE === PREVIEW_STAGE &&
    env.TABLE_NAME === PREVIEW_TABLE_NAME
  );
}
