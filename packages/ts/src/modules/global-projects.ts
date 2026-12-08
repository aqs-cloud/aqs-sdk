import type { AqsClient } from "../client.js";
import type { ApiResponse } from "../types.js";

// Global projects: one project across every region, shown on one canvas.
// A global project (`gpj_<uuid>`) owns hidden regional "child" projects
// (`prj_<uuid>`), one per region and type, created on demand with
// `ensureChild`. Create resources with the usual product endpoints and the
// child's project id.
//
// Scoped and machine tokens are refused with 403 GLOBAL_PROJECT_SCOPED_TOKEN;
// workspaces without the feature get 404 GLOBAL_PROJECTS_UNAVAILABLE.

/** Global project ids start with `gpj_`; classic project ids with `prj_`. */
export const GLOBAL_PROJECT_ID_PREFIX = "gpj_";

/** Whether `value` is a global project id (`gpj_…`). */
export function isGlobalProjectId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(GLOBAL_PROJECT_ID_PREFIX);
}

export interface GlobalProjectCounts {
  cells: number;
  runningCells: number;
  volumes: number;
  boxes: number;
  databases: number;
  realtime: number;
  streams: number;
  storage: number;
}

/** Dollar amounts as decimal strings. */
export interface GlobalProjectBilling {
  /** Live burn, dollars per hour. */
  hourlyCost: string;
  /** Hourly burn × 730. */
  monthlyCost: string;
  /** Spent this UTC month, dollars. */
  spentAmount: string;
  /** Spent since creation, dollars. */
  totalConsumed: string;
}

export interface GlobalProjectRegion {
  id: string;
  name: string;
  location: string | null;
}

export interface GlobalProjectSummary {
  id: string;
  kind: "global";
  name: string;
  status: "active" | "deleting";
  ownership: "personal" | "organization";
  organizationId: string | null;
  organizationName: string | null;
  groupId: string | null;
  /** Monthly Cap in dollars; "-1.00" (or <= 0) when unlimited. */
  budget: string;
  /** Real regions holding Cells, Boxes or Storage (managed services never). */
  regions: GlobalProjectRegion[];
  hasManagedServices: boolean;
  counts: GlobalProjectCounts;
  /** Null when the caller may not see billing. */
  billing: GlobalProjectBilling | null;
  permissions: {
    canEdit: boolean;
    canCreate: boolean;
    canDelete: boolean;
    canManageBilling: boolean;
  };
  createdAt: string;
  updatedAt: string;
}

export interface GlobalProjectList {
  /** Whether the caller may create a global project in the workspace. */
  enabled: boolean;
  items: GlobalProjectSummary[];
}

export interface ListGlobalProjectsParams {
  /** Only this organization's global projects. */
  organizationId?: string;
}

export interface CreateGlobalProjectParams {
  name: string;
  organizationId?: string;
  groupId?: string;
  /** Monthly Cap in dollars, e.g. "50.00"; "-1.00" or omitted for unlimited. */
  budget?: string;
}

export interface UpdateGlobalProjectParams {
  name?: string;
  /** Monthly Cap in dollars; "-1.00" for unlimited. */
  budget?: string;
  /** Null removes the project from its group. */
  groupId?: string | null;
}

export type GlobalProjectChildType = "cell" | "box" | "storage" | "managed";
export type GlobalManagedService = "database" | "realtime" | "stream";

export interface EnsureGlobalProjectChildParams {
  type: GlobalProjectChildType;
  /** Required for cell, box and storage. */
  regionId?: string;
  /** For `type: "managed"`: AQS Cloud places managed services, not a region. */
  managedService?: GlobalManagedService;
}

export interface GlobalProjectChild {
  /** The child project id: pass it to the existing product endpoints. */
  projectId: string;
  type: GlobalProjectChildType;
  /** The child's region, or "global" for managed services. */
  regionId: string;
  /** True when this call created the child. */
  created: boolean;
}

// --- Canvas graph (GET /api/v1/global-projects/:id/graph) ---

export interface GlobalCanvasNode {
  /** Stable id derived from the resource (`container:<id>`, `managed:<id>` …). */
  id: string;
  kind: string;
  parentId: string | null;
  label: string | null;
  detail: string | null;
  status: string | null;
  regionId: string | null;
  projectId: string | null;
  projectType: string | null;
  href: string | null;
  icon: string | null;
  folderId: string | null;
  external: boolean;
}

/**
 * `private`: inside one region's private network. `public`: over a public TLS
 * endpoint. There is no private network between regions.
 */
export type GlobalEdgePath = "private" | "public";

export interface GlobalCanvasEdge {
  id: string;
  kind: string;
  source: string;
  target: string;
  label: string | null;
  path: GlobalEdgePath;
}

export interface GlobalCanvasLayout {
  nodes: Record<string, { x: number; y: number; w?: number; h?: number; hidden?: boolean }>;
  viewport?: { x: number; y: number; zoom: number } | null;
}

export interface GlobalCanvasRegion {
  id: string;
  name: string;
  location: string | null;
  display: { lat: number; lon: number; city: string | null; countryCode: string | null } | null;
  /** Latency probe slug the Dashboard uses for region latency checks (`htm-<slug>`). */
  probeSlug: string | null;
  products: { cell: boolean; box: boolean; storage: boolean };
  /** Region paused for new actions (capacity full). */
  actionsDisabled: boolean;
}

export interface GlobalCanvasGraph {
  globalProjectId: string;
  regions: GlobalCanvasRegion[];
  managed: { database: boolean; realtime: boolean; stream: boolean };
  children: Array<{ projectId: string; type: GlobalProjectChildType; regionId: string }>;
  nodes: GlobalCanvasNode[];
  edges: GlobalCanvasEdge[];
  layout: GlobalCanvasLayout;
  /** Notes, frames, drawn edges, planned nodes and labels. */
  annotations: Record<string, unknown>;
  version: number;
  canManage: boolean;
  truncated: boolean;
}

// --- Live snapshot (GET /api/v1/global-projects/:id/live) ---

export interface GlobalLiveSnapshot {
  at: string;
  nodes: Array<{
    /** Canvas node id. */
    id: string;
    status: string | null;
    cpuPercent: number | null;
    memoryPercent: number | null;
    networkBytesPerSecond: number | null;
  }>;
  regions: Array<{ regionId: string; reachable: boolean }>;
}

// --- Billing breakdown (GET /api/v1/global-projects/:id/billing) ---

/** Money in micro-USD (1 USD = 1,000,000). */
export interface GlobalBillingBreakdown {
  currency: "USD";
  hourlyMicroUsd: number;
  monthToDateMicroUsd: number;
  /** Month-to-date plus the current burn until the end of the UTC month. */
  forecastMicroUsd: number;
  /** Monthly Cap, or null when unlimited. */
  capMicroUsd: number | null;
  /** Whether a cap can be set now (every regional Scheduler enforces it). */
  capsAvailable: boolean;
  periodStart: string;
  resetsAt: string;
  regions: Array<{ regionId: string; label: string; hourlyMicroUsd: number; monthMicroUsd: number }>;
  families: Array<{ family: "compute" | "storage" | "managed" | "streams" | "other"; monthMicroUsd: number }>;
  top: Array<{
    nodeId: string | null;
    resourceType: string;
    resourceId: string;
    label: string;
    /** Region id, or "global" for managed services. */
    regionId: string;
    monthMicroUsd: number;
  }>;
  /** Daily spend this month, oldest first. */
  daily: Array<{ day: string; microUsd: number }>;
}

export class GlobalProjectsModule {
  constructor(private readonly client: AqsClient) {}

  /**
   * Global projects the caller sees (personal and organizations), newest first
   */
  public async list(
    params: ListGlobalProjectsParams = {},
  ): Promise<ApiResponse<GlobalProjectList>> {
    return this.client.request<GlobalProjectList>("/api/v1/global-projects", {
      query: { organizationId: params.organizationId },
    });
  }

  /**
   * Get a global project by ID
   */
  public async get(
    globalProjectId: string,
  ): Promise<ApiResponse<GlobalProjectSummary>> {
    return this.client.request<GlobalProjectSummary>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}`,
    );
  }

  /**
   * Create a global project
   */
  public async create(
    params: CreateGlobalProjectParams,
  ): Promise<ApiResponse<GlobalProjectSummary>> {
    return this.client.request<GlobalProjectSummary>(
      "/api/v1/global-projects/create",
      { method: "POST", body: params },
    );
  }

  /**
   * Rename, set the Monthly Cap or move a global project to a group
   */
  public async update(
    globalProjectId: string,
    params: UpdateGlobalProjectParams,
  ): Promise<ApiResponse<GlobalProjectSummary>> {
    return this.client.request<GlobalProjectSummary>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/update`,
      { method: "PUT", body: params },
    );
  }

  /**
   * Delete an empty global project (409 GLOBAL_PROJECT_NOT_EMPTY while
   * resources remain)
   */
  public async delete(
    globalProjectId: string,
  ): Promise<ApiResponse<{ success: boolean }>> {
    return this.client.request<{ success: boolean }>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/delete`,
      { method: "DELETE" },
    );
  }

  /**
   * The hidden regional project that holds resources of `type` in a region
   * (or a managed service), created on first use. Create the resource with
   * the usual product endpoint and the returned `projectId`.
   */
  public async ensureChild(
    globalProjectId: string,
    params: EnsureGlobalProjectChildParams,
  ): Promise<ApiResponse<GlobalProjectChild>> {
    return this.client.request<GlobalProjectChild>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/children/ensure`,
      { method: "POST", body: params },
    );
  }

  /**
   * Live cost by region, family and resource, with the Monthly Cap
   */
  public async billing(
    globalProjectId: string,
  ): Promise<ApiResponse<GlobalBillingBreakdown>> {
    return this.client.request<GlobalBillingBreakdown>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/billing`,
    );
  }

  /**
   * The canvas: regions, resources, links and the saved layout
   */
  public async graph(
    globalProjectId: string,
  ): Promise<ApiResponse<GlobalCanvasGraph>> {
    return this.client.request<GlobalCanvasGraph>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/graph`,
    );
  }

  /**
   * Live status and usage of the canvas nodes, and region reachability
   */
  public async live(
    globalProjectId: string,
  ): Promise<ApiResponse<GlobalLiveSnapshot>> {
    return this.client.request<GlobalLiveSnapshot>(
      `/api/v1/global-projects/${encodeURIComponent(globalProjectId)}/live`,
    );
  }
}
