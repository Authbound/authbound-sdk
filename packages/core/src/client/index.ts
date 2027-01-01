/**
 * Client exports.
 */

export type { BrowserSession } from "./browser-session";
export {
  type AuthboundClientConfig,
  DEFAULT_CONFIG,
  getConfigFromEnv,
  type ResolvedConfig,
  resolveConfig,
} from "./config";
export {
  type AuthboundClient,
  configure,
  createClient,
  getClient,
  isConfigured,
  runBrowserSessionMutation,
} from "./factory";

export {
  createHttpClient,
  createVerificationClient,
  type HttpClient,
  type HttpResponse,
  type RequestOptions,
  type VerificationClient,
} from "./http";
