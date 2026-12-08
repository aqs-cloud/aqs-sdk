import type {
  AqsClientOptions,
  ApiResponse,
  ApiErrorResponse,
} from './types.js';

import { AuthModule } from './modules/auth.js';
import { ProjectsModule } from './modules/projects.js';
import { OrganizationsModule } from './modules/organizations.js';
import { DomainsModule } from './modules/domains.js';
import { GpuModule } from './modules/gpu.js';
import { BillingModule } from './modules/billing.js';
import { SystemModule } from './modules/system.js';
import { RegionsModule } from './modules/regions.js';
import { TemplatesModule } from './modules/templates.js';
import { CliModule } from './modules/cli.js';
import { GithubModule } from './modules/github.js';
import { MarketplaceModule } from './modules/marketplace.js';
import { CoursesModule } from './modules/courses.js';
import { SubaccountsModule } from './modules/subaccounts.js';
import { PlatformKeysModule } from './modules/platform-keys.js';
import { ManagedModule } from './modules/managed.js';
import { MailModule } from './modules/mail.js';
import { AnalyticsModule } from './modules/analytics.js';
import { MigrationBatchesModule, ProjectMovesModule } from './modules/migrations.js';
import { GlobalProjectsModule } from './modules/global-projects.js';

/** SDK version, sent as `User-Agent: aqs-js/<version>` outside browsers. */
export const VERSION = '1.0.0';
/** The User-Agent value this SDK sends (server runtimes only; browsers keep their own). */
export const USER_AGENT = `aqs-js/${VERSION}`;

/**
 * Custom Error thrown when AQS API returns an error response
 */
export class AqsApiError extends Error {
  public readonly statusCode: number;
  public readonly meta?: unknown;
  public readonly rawResponse?: unknown;
  /** Machine-readable error code, e.g. `MANAGED_REALTIME_ENGINE_UNSUPPORTED` (from `error.code`). */
  public readonly code?: string;
  /** Extra error details the API chose to expose (from `error.details`). */
  public readonly details?: unknown;
  /** Server-side error id for 5xx errors; quote it when contacting support. */
  public readonly errorId?: string;
  /** The request id from the error envelope's `meta`. */
  public readonly requestId?: string;

  constructor(message: string, statusCode: number, rawResponse?: unknown, meta?: unknown) {
    super(message);
    this.name = 'AqsApiError';
    this.statusCode = statusCode;
    this.rawResponse = rawResponse;
    this.meta = meta;
    const envelope = rawResponse as { error?: unknown; meta?: { requestId?: unknown } } | undefined;
    const error = envelope && typeof envelope === 'object' ? envelope.error : undefined;
    if (error && typeof error === 'object') {
      const payload = error as { code?: unknown; details?: unknown; errorId?: unknown };
      if (typeof payload.code === 'string') this.code = payload.code;
      if (payload.details !== undefined) this.details = payload.details;
      if (typeof payload.errorId === 'string') this.errorId = payload.errorId;
    }
    const requestId = (meta as { requestId?: unknown } | undefined)?.requestId ?? envelope?.meta?.requestId;
    if (typeof requestId === 'string') this.requestId = requestId;
    Object.setPrototypeOf(this, AqsApiError.prototype);
  }
}

/**
 * AQS API Client
 */
export class AqsClient {
  public readonly baseUrl: string;
  private readonly token?: string;
  private readonly customFetch: typeof fetch;
  private readonly timeout: number;
  private readonly subaccountId?: string;

  // Module Instances
  public readonly auth: AuthModule;
  public readonly projects: ProjectsModule;
  /** Global projects: one project across every region (`gpj_…`). */
  public readonly globalProjects: GlobalProjectsModule;
  public readonly migrationBatches: MigrationBatchesModule;
  public readonly projectMoves: ProjectMovesModule;
  public readonly organizations: OrganizationsModule;
  public readonly domains: DomainsModule;
  public readonly gpu: GpuModule;
  public readonly billing: BillingModule;
  public readonly system: SystemModule;
  public readonly regions: RegionsModule;
  public readonly templates: TemplatesModule;
  public readonly cli: CliModule;
  public readonly github: GithubModule;
  public readonly marketplace: MarketplaceModule;
  public readonly courses: CoursesModule;
  public readonly subaccounts: SubaccountsModule;
  public readonly platformKeys: PlatformKeysModule;
  /** Managed Services: databases and realtime servers. */
  public readonly managed: ManagedModule;
  /** AQS Mail mailbox administration (mailboxes, people, identities, keys). */
  public readonly mail: MailModule;
  /** Web Analytics: sites, reports, goals, funnels, segments, shared dashboards and ingest keys. */
  public readonly analytics: AnalyticsModule;

  constructor(options: AqsClientOptions = {}) {
    const env = typeof process !== 'undefined' && process.env ? process.env : undefined;
    this.baseUrl = (options.baseUrl || env?.AQS_API_URL || 'https://api.aqscloud.online').replace(/\/$/, '');

    // Resolve token from options or environment variable
    const envToken = env?.AQS_TOKEN;
    this.token = options.token || envToken;

    this.customFetch = options.fetch || globalThis.fetch;
    this.timeout = options.timeout || 30000;
    this.subaccountId = options.subaccountId;

    // Instantiate Modules
    this.auth = new AuthModule(this);
    this.projects = new ProjectsModule(this);
    this.globalProjects = new GlobalProjectsModule(this);
    this.migrationBatches = new MigrationBatchesModule(this);
    this.projectMoves = new ProjectMovesModule(this);
    this.organizations = new OrganizationsModule(this);
    this.domains = new DomainsModule(this);
    this.gpu = new GpuModule(this);
    this.billing = new BillingModule(this);
    this.system = new SystemModule(this);
    this.regions = new RegionsModule(this);
    this.templates = new TemplatesModule(this);
    this.cli = new CliModule(this);
    this.github = new GithubModule(this);
    this.marketplace = new MarketplaceModule(this);
    this.courses = new CoursesModule(this);
    this.subaccounts = new SubaccountsModule(this);
    this.platformKeys = new PlatformKeysModule(this);
    this.managed = new ManagedModule(this);
    this.mail = new MailModule(this);
    this.analytics = new AnalyticsModule(this);
  }

  /**
   * Internal generic request dispatcher
   */
  public async request<T>(
    endpointPath: string,
    options: {
      method?: string;
      body?: unknown;
      query?: Record<string, string | number | boolean | undefined>;
      headers?: Record<string, string>;
    } = {}
  ): Promise<ApiResponse<T>> {
    const { method = 'GET', body, query, headers = {} } = options;

    let url = `${this.baseUrl}${endpointPath}`;

    if (query) {
      const searchParams = new URLSearchParams();
      Object.entries(query).forEach(([key, value]) => {
        if (value !== undefined && value !== null) {
          searchParams.append(key, String(value));
        }
      });
      const queryString = searchParams.toString();
      if (queryString) {
        url += (url.includes('?') ? '&' : '?') + queryString;
      }
    }

    const reqHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...headers,
    };

    // Browsers forbid setting User-Agent; send it only from server runtimes.
    if (typeof window === 'undefined' && !reqHeaders['User-Agent']) {
      reqHeaders['User-Agent'] = USER_AGENT;
    }

    if (this.token) {
      reqHeaders['Authorization'] = `Bearer ${this.token}`;
    }
    if (this.subaccountId) {
      reqHeaders['X-AQS-Subaccount'] = this.subaccountId;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await this.customFetch(url, {
        method,
        headers: reqHeaders,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      clearTimeout(timer);

      const contentType = response.headers.get('content-type') || '';
      let resJson: any;

      if (contentType.includes('application/json')) {
        resJson = await response.json();
      } else {
        const text = await response.text();
        resJson = { ok: response.ok, data: text };
      }

      if (!response.ok || resJson.ok === false) {
        const errResp = resJson as ApiErrorResponse;
        const msg =
          typeof errResp?.error === 'string'
            ? errResp.error
            : errResp?.error?.message || `HTTP ${response.status} Request Failed`;

        throw new AqsApiError(msg, response.status, resJson, errResp?.meta);
      }

      return resJson as ApiResponse<T>;
    } catch (err: any) {
      clearTimeout(timer);
      if (err instanceof AqsApiError) {
        throw err;
      }
      if (err.name === 'AbortError') {
        throw new AqsApiError(`Request timed out after ${this.timeout}ms`, 408);
      }
      throw new AqsApiError(err.message || 'Network error connecting to AQS API', 0);
    }
  }
}
