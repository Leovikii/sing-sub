import type { R2Bucket } from '@cloudflare/workers-types';

export interface Env {
  WORKSPACE_BUCKET: R2Bucket;
  ACCESS_ISSUER?: string;
  ACCESS_AUDIENCE?: string;
  SUBSCRIPTION_SIGNING_SECRET: string;
  R2_WARNING_BYTES?: string;
  R2_HISTORY_PAUSE_BYTES?: string;
}
