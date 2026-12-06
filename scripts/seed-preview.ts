import {
  AdminCreateUserCommand,
  AdminGetUserCommand,
  CognitoIdentityProviderClient,
  UsernameExistsException,
  UpdateUserPoolClientCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, PutCommand } from '@aws-sdk/lib-dynamodb';
import { PREVIEW_ROSTER_PK } from '../backend/lib/preview-roster.js';
import { fetchPostseasonEvents } from '../backend/lib/espn-scoreboard-client.js';
import {
  playoffGamesFromEvents,
} from '../shared/playoffs.js';
import { PREVIEW_TABLE_NAME } from '../shared/stage.js';
import {
  gameSortKey,
  playoffPartitionKey,
  PLAYOFF_META_SORT_KEY,
  weekPartitionKey,
  WEEK_META_SORT_KEY,
  ACTIVE_SEASON_PARTITION_KEY,
  ACTIVE_SEASON_SORT_KEY,
  playerPartitionKey,
  pickSortKey,
  pickGsi1PartitionKey,
  pickGsi1SortKey,
  seasonWeekToken,
} from '../shared/dynamo.js';
import {
  TARGET_REGION,
  assertTargetAccount,
} from './aws-context.js';

const STACK_TABLE = PREVIEW_TABLE_NAME;
const SEASON = 2025;

function emailsFromEnv(): string[] {
  const raw = process.env.PREVIEW_EMAILS ?? '';
  const emails = raw
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
  if (emails.length === 0) {
    throw new Error('PREVIEW_EMAILS is required (comma-separated)');
  }
  for (const email of emails) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new Error('PREVIEW_EMAILS contains an invalid address');
    }
  }
  return emails;
}

async function inviteOrLoadPreviewUser(
  cognito: CognitoIdentityProviderClient,
  userPoolId: string,
  email: string,
): Promise<string> {
  let sub: string | undefined;
  try {
    const created = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: userPoolId,
        Username: email,
        DesiredDeliveryMediums: ['EMAIL'],
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
      }),
    );
    sub = created.User?.Attributes?.find(
      (attribute) => attribute.Name === 'sub',
    )?.Value;
    if (sub) {
      console.log(`Invited preview user ${email}`);
    }
  } catch (error) {
    if (!(error instanceof UsernameExistsException)) {
      throw error;
    }
    const existing = await cognito.send(
      new AdminGetUserCommand({
        UserPoolId: userPoolId,
        Username: email,
      }),
    );
    sub = existing.UserAttributes?.find(
      (attribute) => attribute.Name === 'sub',
    )?.Value;
    if (sub) {
      console.log(`Preview user ${email} already exists`);
    }
  }
  if (!sub) {
    throw new Error('Cognito did not return a subject for a preview user');
  }
  return sub;
}

function displayName(email: string): string {
  const local = email.split('@')[0] ?? 'Player';
  return `${local} (preview)`;
}

async function main(): Promise<void> {
  await assertTargetAccount();
  const tableName = process.env.PREVIEW_TABLE_NAME ?? '';
  const userPoolId = process.env.PREVIEW_USER_POOL_ID ?? '';
  const clientId = process.env.PREVIEW_USER_POOL_CLIENT_ID ?? '';
  const siteUrl = process.env.PREVIEW_SITE_URL ?? '';
  if (tableName !== STACK_TABLE) {
    throw new Error(`Refusing to seed table "${tableName || 'unset'}"`);
  }
  if (!userPoolId || !clientId || !siteUrl.startsWith('https://')) {
    throw new Error('Preview user pool, client, and site URL are required');
  }
  if (siteUrl.includes('locks.inov8.cc')) {
    throw new Error('Refusing to point the preview pool at the production domain');
  }

  const emails = emailsFromEnv();
  const cognito = new CognitoIdentityProviderClient({ region: TARGET_REGION });
  await cognito.send(
    new UpdateUserPoolClientCommand({
      UserPoolId: userPoolId,
      ClientId: clientId,
      CallbackURLs: [siteUrl],
      LogoutURLs: [siteUrl],
      AllowedOAuthFlows: ['code'],
      AllowedOAuthScopes: ['openid', 'email'],
      AllowedOAuthFlowsUserPoolClient: true,
      SupportedIdentityProviders: ['COGNITO'],
      ExplicitAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
    }),
  );

  const dynamo = DynamoDBDocumentClient.from(
    new DynamoDBClient({ region: TARGET_REGION }),
  );
  const players: { sub: string; email: string; displayName: string }[] = [];
  for (const email of emails) {
    const sub = await inviteOrLoadPreviewUser(cognito, userPoolId, email);
    players.push({ sub, email, displayName: displayName(email) });
  }

  const now = new Date().toISOString();
  await dynamo.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: ACTIVE_SEASON_PARTITION_KEY,
        SK: ACTIVE_SEASON_SORT_KEY,
        season: SEASON,
        week: 18,
        updatedAt: now,
        seed: 'preview-2025',
      },
    }),
  );
  await dynamo.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: weekPartitionKey(SEASON, 18),
        SK: WEEK_META_SORT_KEY,
        season: SEASON,
        week: 18,
        status: 'complete',
        seasonWeek: seasonWeekToken(SEASON, 18),
        seed: 'preview-2025',
      },
    }),
  );

  const seedGames = [
    ['seed-2025-w18-1', 'Kansas City Chiefs', 'Buffalo Bills', 'KC', 'BUF', 27, 17],
    ['seed-2025-w18-2', 'Philadelphia Eagles', 'Dallas Cowboys', 'PHI', 'DAL', 24, 20],
    ['seed-2025-w18-3', 'Detroit Lions', 'Green Bay Packers', 'DET', 'GB', 31, 24],
  ] as const;
  for (const [id, away, home, awayAbbr, homeAbbr, awayScore, homeScore] of seedGames) {
    await dynamo.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          PK: weekPartitionKey(SEASON, 18),
          SK: gameSortKey(id),
          id,
          awayTeam: away,
          homeTeam: home,
          awayAbbr,
          homeAbbr,
          commenceTime: '2026-01-04T18:00:00.000Z',
          awaySpread: -3,
          homeSpread: 3,
          awayScore,
          homeScore,
          status: 'final',
          bookmaker: 'seed',
          oddsUpdatedAt: now,
          seed: 'preview-2025-fake-week-18',
        },
      }),
    );
  }

  for (const [index, player] of players.entries()) {
    await dynamo.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          PK: PREVIEW_ROSTER_PK,
          SK: `PLAYER#${player.sub}`,
          sub: player.sub,
          email: player.email,
          displayName: player.displayName,
          seed: 'preview-2025',
        },
      }),
    );
    for (const game of seedGames) {
      const winner = index === 0;
      const pickedTeam = winner ? game[1] : game[2];
      const spread = winner ? -3 : 3;
      await dynamo.send(
        new PutCommand({
          TableName: tableName,
          Item: {
            PK: playerPartitionKey(player.sub),
            SK: pickSortKey(SEASON, 18, game[0]),
            GSI1PK: pickGsi1PartitionKey(SEASON, 18),
            GSI1SK: pickGsi1SortKey(player.sub, game[0]),
            playerId: player.sub,
            gameId: game[0],
            seasonWeek: seasonWeekToken(SEASON, 18),
            pickedTeam,
            spreadAtPick: spread,
            submittedAt: now,
            result: winner ? 'win' : 'loss',
            seed: 'preview-2025-fake-pick',
          },
        }),
      );
    }
  }

  const events = await fetchPostseasonEvents(
    { get: (url) => fetch(url) },
    SEASON,
  );
  const games = playoffGamesFromEvents(events);
  if (games.length !== 13) {
    throw new Error(`Expected 13 real 2025 playoff games, found ${games.length}`);
  }
  for (const game of games) {
    await dynamo.send(
      new PutCommand({
        TableName: tableName,
        Item: {
          PK: playoffPartitionKey(SEASON),
          SK: gameSortKey(game.id),
          season: SEASON,
          ...game,
          awayScore: null,
          homeScore: null,
          status: 'scheduled',
          seed: 'preview-2025-espn',
        },
      }),
    );
  }
  await dynamo.send(
    new PutCommand({
      TableName: tableName,
      Item: {
        PK: playoffPartitionKey(SEASON),
        SK: PLAYOFF_META_SORT_KEY,
        season: SEASON,
        status: 'open',
        updatedAt: now,
        seed: 'preview-2025',
      },
    }),
  );
  console.log(
    `Seeded 2025 preview: ${players.length} invited users, ${games.length} playoff games, fake Week 18 winner is ${players[0]?.displayName ?? 'none'}`,
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : 'Preview seed failed');
  process.exit(1);
});
