export interface RuntimeConfig {
  apiBaseUrl: string;
  authority: string;
  clientId: string;
  cognitoDomain: string;
  /** Present only on the preview stage. Production config omits it. */
  stage?: 'preview';
  /** Short git sha of the preview build. Omitted outside the preview site. */
  buildSha?: string;
}
