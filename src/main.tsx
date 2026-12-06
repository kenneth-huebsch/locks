import { WebStorageStateStore } from 'oidc-client-ts';
import { StrictMode, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from 'react-oidc-context';
import { App } from './App';
import { listWeeks, loadPlayoffs, loadPushVapidKey, loadStandings, loadWeek, savePushSubscription } from './api';
import './index.css';
import {
  loadRuntimeConfig,
  logoutFromCognito,
  type RuntimeConfig,
} from './runtime-config';

function AuthenticatedApp({ config }: { config: RuntimeConfig }) {
  const auth = useAuth();
  const loadWeekForConfig = useCallback(
    (accessToken: string, season: number, week: number, userSub?: string) =>
      loadWeek(accessToken, season, week, config.apiBaseUrl, userSub),
    [config.apiBaseUrl],
  );
  const listWeeksForConfig = useCallback(
    (accessToken: string) => listWeeks(accessToken, config.apiBaseUrl),
    [config.apiBaseUrl],
  );
  const loadStandingsForConfig = useCallback(
    (accessToken: string) => loadStandings(accessToken, config.apiBaseUrl),
    [config.apiBaseUrl],
  );
  const loadPlayoffsForConfig = useCallback(
    (accessToken: string) => loadPlayoffs(accessToken, config.apiBaseUrl),
    [config.apiBaseUrl],
  );
  const loadPushVapidKeyForConfig = useCallback(
    (accessToken: string) => loadPushVapidKey(accessToken, config.apiBaseUrl),
    [config.apiBaseUrl],
  );
  const savePushSubscriptionForConfig = useCallback(
    (
      accessToken: string,
      subscription: Parameters<typeof savePushSubscription>[1],
    ) => savePushSubscription(accessToken, subscription, config.apiBaseUrl),
    [config.apiBaseUrl],
  );
  const logout = useCallback(
    () =>
      logoutFromCognito(
        auth.removeUser,
        (url) => window.location.assign(url),
        config.cognitoDomain,
        config.clientId,
        window.location.origin,
      ),
    [
      auth.removeUser,
      config.clientId,
      config.cognitoDomain,
    ],
  );

  return (
    <App
      auth={{
        isAuthenticated: auth.isAuthenticated,
        isLoading: auth.isLoading,
        error: auth.error,
        accessToken: auth.user?.access_token,
        userSub: auth.user?.profile.sub,
        hasRefreshToken: Boolean(auth.user?.refresh_token),
        signinRedirect: auth.signinRedirect,
        signinSilent: auth.signinSilent,
        logout,
      }}
      stage={config.stage}
      buildSha={config.buildSha}
      loadStandings={loadStandingsForConfig}
      loadPlayoffs={loadPlayoffsForConfig}
      loadPushVapidKey={loadPushVapidKeyForConfig}
      savePushSubscription={savePushSubscriptionForConfig}
      loadWeek={loadWeekForConfig}
      listWeeks={listWeeksForConfig}
    />
  );
}

async function render() {
  const config = await loadRuntimeConfig();
  const root = document.getElementById('root');
  if (!root) {
    throw new Error('Root element was not found');
  }

  createRoot(root).render(
    <StrictMode>
      <AuthProvider
        authority={config.authority}
        client_id={config.clientId}
        onSigninCallback={() => {
          window.history.replaceState({}, document.title, window.location.pathname);
        }}
        redirect_uri={window.location.origin}
        response_type="code"
        scope="openid email"
        userStore={new WebStorageStateStore({ store: window.localStorage })}
      >
        <AuthenticatedApp config={config} />
      </AuthProvider>
    </StrictMode>,
  );
}

void render();
