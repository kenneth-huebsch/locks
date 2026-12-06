import { createRuntimeConfig } from './runtime-config.js';

describe('createRuntimeConfig', () => {
  it('includes the Cognito managed-login domain from stack outputs', () => {
    expect(
      createRuntimeConfig({
        Authority: 'https://issuer.example.com',
        CognitoDomain: 'https://locks.auth.us-east-1.amazoncognito.com',
        UserPoolClientId: 'client-id',
      }),
    ).toEqual({
      apiBaseUrl: '/api',
      authority: 'https://issuer.example.com',
      clientId: 'client-id',
      cognitoDomain: 'https://locks.auth.us-east-1.amazoncognito.com',
    });
  });

  it('adds the preview stage and build sha only for the preview site', () => {
    const outputs = {
      Authority: 'https://issuer.example.com',
      CognitoDomain: 'https://locks.auth.us-east-1.amazoncognito.com',
      UserPoolClientId: 'client-id',
    };
    expect(
      createRuntimeConfig(outputs, { stage: 'preview', buildSha: '56b9298' }),
    ).toMatchObject({ stage: 'preview', buildSha: '56b9298' });
    expect(createRuntimeConfig(outputs, { buildSha: '56b9298' })).not.toHaveProperty(
      'buildSha',
    );
  });
});
