import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { isPreviewStage } from '../../shared/stage.js';

export const PREVIEW_ROSTER_PK = 'CONFIG#ROSTER';

export interface PreviewPlayer {
  sub: string;
  displayName: string;
  email: string;
}

export async function loadPreviewRoster(
  dynamo: {
    send(command: QueryCommand): Promise<{ Items?: Record<string, unknown>[] }>;
  },
  tableName: string,
): Promise<PreviewPlayer[] | null> {
  if (!isPreviewStage(process.env) || tableName !== 'locks-preview') {
    return null;
  }
  const result = await dynamo.send(
    new QueryCommand({
      TableName: tableName,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :player)',
      ExpressionAttributeValues: {
        ':pk': PREVIEW_ROSTER_PK,
        ':player': 'PLAYER#',
      },
      ConsistentRead: true,
    }),
  );
  return (result.Items ?? []).flatMap((item) => {
    if (typeof item.sub !== 'string' || typeof item.displayName !== 'string') {
      return [];
    }
    return [
      {
        sub: item.sub,
        displayName: item.displayName,
        email: typeof item.email === 'string' ? item.email : '',
      },
    ];
  });
}
