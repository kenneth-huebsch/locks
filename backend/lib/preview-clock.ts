import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { isPreviewStage } from '../../shared/stage.js';

export const PREVIEW_CLOCK_PK = 'CONFIG#CLOCK';
export const PREVIEW_CLOCK_SK = 'NOW';

export interface PreviewClockReader {
  send(command: GetCommand): Promise<{ Item?: Record<string, unknown> }>;
}

/** Production always uses the wall clock and never reads a clock item. */
export async function resolveNow(
  dynamo: PreviewClockReader,
  tableName: string,
): Promise<Date> {
  if (!isPreviewStage(process.env) || tableName !== 'locks-preview') {
    return new Date();
  }
  const result = await dynamo.send(
    new GetCommand({
      TableName: tableName,
      Key: { PK: PREVIEW_CLOCK_PK, SK: PREVIEW_CLOCK_SK },
      ConsistentRead: true,
    }),
  );
  const iso = result.Item?.now;
  if (typeof iso !== 'string') {
    return new Date();
  }
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) ? parsed : new Date();
}
