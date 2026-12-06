import { describe, expect, it } from 'vitest';
import {
  PLAYOFF_META_SORT_KEY,
  PUSH_CONFIG_PARTITION_KEY,
  PUSH_SUBSCRIPTION_SORT_PREFIX,
  PUSH_VAPID_SORT_KEY,
  playoffGsi1PartitionKey,
  playoffPartitionKey,
  playoffPickGsi1SortKey,
  playoffPickSortKey,
  playoffValueSortKey,
  pushSubscriptionSortKey,
} from './dynamo.js';

describe('push key helpers', () => {
  it('stores VAPID keys under a single config item', () => {
    expect(PUSH_CONFIG_PARTITION_KEY).toBe('CONFIG#PUSH');
    expect(PUSH_VAPID_SORT_KEY).toBe('VAPID');
  });

  it('scopes subscriptions under a hashed endpoint sort key', () => {
    expect(pushSubscriptionSortKey('abc123')).toBe('PUSH#abc123');
    expect(PUSH_SUBSCRIPTION_SORT_PREFIX).toBe('PUSH#');
  });
});

describe('playoff key helpers', () => {
  it('keeps the postseason pool off the regular-season week partitions', () => {
    expect(playoffPartitionKey(2026)).toBe('PLAYOFF#2026');
    expect(PLAYOFF_META_SORT_KEY).toBe('META');
    expect(playoffPickSortKey(2026, 'espn-1')).toBe(
      'PLAYOFFPICK#2026#GAME#espn-1',
    );
    expect(playoffValueSortKey(2026, 1)).toBe('PLAYOFFVAL#2026#01');
    expect(playoffValueSortKey(2026, 13)).toBe('PLAYOFFVAL#2026#13');
    expect(playoffGsi1PartitionKey(2026)).toBe('PLAYOFF#2026');
    expect(playoffPickGsi1SortKey('sub', 'espn-1')).toBe('PICK#sub#GAME#espn-1');
  });
});
