/**
 * Deployment settings (Supabase instance, inbound email...), read at runtime
 * so that one build can be deployed to any environment.
 *
 * They come from window._atomicCrmConfig, set by the config.js file that
 * index.html loads before the app, rendered by scripts/renderRuntimeConfig.ts.
 */
export interface RuntimeConfig {
  supabaseUrl?: string;
  supabasePublishableKey?: string;
  isDemo?: boolean;
  inboundEmail?: string;
  attachmentsBucket?: string;
  googleWorkplaceDomain?: string;
  googleSignInDomain?: string;
  googlePickerApiKey?: string;
  googleCloudProjectNumber?: string;
  disableEmailPasswordAuthentication?: boolean;
  /** Lets accounts seeded by scripts/fixtures/seedCRM.ts sign in. Loopback only. */
  syntheticLane?: boolean;
}

declare global {
  interface Window {
    _atomicCrmConfig?: RuntimeConfig;
  }
}

export const config: RuntimeConfig = window._atomicCrmConfig ?? {};
