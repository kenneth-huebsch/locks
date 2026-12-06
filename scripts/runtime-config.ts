import type { RuntimeConfig } from '../shared/runtime-config.js';
import {
  type StackOutputs,
  requireOutput,
} from './aws-context.js';

export function createRuntimeConfig(
  outputs: StackOutputs,
  options?: { stage?: 'preview'; buildSha?: string },
): RuntimeConfig {
  const preview = options?.stage === 'preview';
  return {
    apiBaseUrl: '/api',
    authority: requireOutput(outputs, 'Authority'),
    clientId: requireOutput(outputs, 'UserPoolClientId'),
    cognitoDomain: requireOutput(outputs, 'CognitoDomain'),
    ...(preview ? { stage: 'preview' as const } : {}),
    ...(preview && options?.buildSha ? { buildSha: options.buildSha } : {}),
  };
}
