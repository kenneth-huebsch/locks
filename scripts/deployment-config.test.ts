import { readFile } from 'node:fs/promises';

describe('deployment commands', () => {
  it('keeps noninteractive CDK options inside dedicated npm scripts', async () => {
    const packageJson = JSON.parse(
      await readFile('package.json', 'utf8'),
    ) as {
      scripts: Record<string, string>;
    };

    expect(packageJson.scripts['deploy:oidc']).toBe(
      'tsx scripts/deploy-oidc.ts',
    );
    expect(packageJson.scripts['deploy:infrastructure']).toBe(
      'cdk --app "npx tsx infrastructure/bin/locks.ts" deploy LocksAppStack --require-approval never',
    );
    expect(packageJson.scripts['destroy:app']).toBe(
      'cdk --app "npx tsx infrastructure/bin/locks.ts" destroy LocksAppStack --force',
    );
    expect(packageJson.scripts['destroy:oidc']).toBe(
      'tsx scripts/destroy-oidc.ts',
    );
  });

  it('updates the bootstrap execution policy before it creates preview identities', async () => {
    const script = await readFile('scripts/deploy-oidc.ts', 'utf8');
    const body = script.slice(script.indexOf('await assertTargetAccount()'));
    const oidc = body.indexOf("deployExclusively('LocksGitHubOidcStack')");
    const wait = body.indexOf('await delay(IAM_PROPAGATION_WAIT_MS)');
    const preview = body.indexOf(
      "deployExclusively('LocksPreviewIdentityStack')",
    );

    expect(script).toContain('export const IAM_PROPAGATION_WAIT_MS = 60_000');
    expect(script).toContain("'--exclusively'");
    expect(oidc).toBeGreaterThan(-1);
    expect(wait).toBeGreaterThan(oidc);
    expect(preview).toBeGreaterThan(wait);
  });

  it('uses the app-only dedicated deployment command in CI', async () => {
    const workflow = await readFile('.github/workflows/deploy.yml', 'utf8');

    expect(workflow).toContain('run: npm run deploy:infrastructure');
    expect(workflow).not.toContain('npm run deploy:oidc');
    expect(workflow).not.toContain('npm run cdk -- deploy');
  });

  it('documents dedicated deployment commands', async () => {
    const readme = await readFile('README.md', 'utf8');

    expect(readme).toContain('npm run deploy:oidc');
    expect(readme).toContain('npm run deploy:infrastructure');
    expect(readme).not.toContain('npm run cdk -- deploy');
    expect(readme).toContain('npm run destroy:app');
    expect(readme).toContain('npm run destroy:oidc');
    expect(readme).not.toContain('npm run cdk -- destroy');
  });

  it('adopts both execution policies with repeated CDK bootstrap flags', async () => {
    const readme = await readFile('README.md', 'utf8');
    const executionPolicyFlag = '--cloudformation-execution-policies';

    expect(readme.match(new RegExp(executionPolicyFlag, 'g'))).toHaveLength(5);
    expect(readme).toContain(
      `${executionPolicyFlag} "arn:aws:iam::580956784928:policy/LocksCdkExecutionPolicy"`,
    );
    expect(readme).toContain(
      `${executionPolicyFlag} "arn:aws:iam::580956784928:policy/LocksCdkIamExecutionPolicy"`,
    );
    expect(readme.match(/policy\/LocksCdkExecutionPolicy/g)).toHaveLength(3);
    expect(readme.match(/policy\/LocksCdkIamExecutionPolicy/g)).toHaveLength(3);
    expect(readme).toContain(
      `${executionPolicyFlag} "arn:aws:iam::aws:policy/AdministratorAccess"`,
    );
  });

  it('pins third-party actions to immutable v4 commit SHAs', async () => {
    const workflow = await readFile('.github/workflows/deploy.yml', 'utf8');

    expect(workflow).toContain(
      'uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4',
    );
    expect(workflow).toContain(
      'uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4',
    );
    expect(workflow).toContain(
      'uses: aws-actions/configure-aws-credentials@7474bc4690e29a8392af63c5b98e7449536d5c3a # v4',
    );
    expect(workflow).not.toMatch(/uses: .+@v4(?:\s|$)/);
  });
});
