import { GetCommand } from '@aws-sdk/lib-dynamodb';
import { isPreviewStage } from '../../shared/stage.js';

export const PREVIEW_CLOCK_PK = 'CONFIG#CLOCK';
export const PREVIEW_CLOCK_SK = 'NOW';

export interface PreviewClockReader {
  send(command: GetCommand): Promise<{ Item?: Record<string, unknown> }>;
}

export interface PreviewClockState {
  now: string | null;
  usingRealTime: boolean;
}

/** Production always uses the wall clock and never reads a clock item. */
export async function describePreviewClock(
  dynamo: PreviewClockReader,
  tableName: string,
): Promise<PreviewClockState> {
  if (!isPreviewStage(process.env) || tableName !== 'locks-preview') {
    return { now: null, usingRealTime: true };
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
    return { now: null, usingRealTime: true };
  }
  const parsed = new Date(iso);
  if (!Number.isFinite(parsed.getTime())) {
    return { now: null, usingRealTime: true };
  }
  return { now: parsed.toISOString(), usingRealTime: false };
}

export async function resolveNow(
  dynamo: PreviewClockReader,
  tableName: string,
): Promise<Date> {
  const clock = await describePreviewClock(dynamo, tableName);
  return clock.usingRealTime || !clock.now ? new Date() : new Date(clock.now);
}
