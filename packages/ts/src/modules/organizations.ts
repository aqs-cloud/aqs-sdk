import { AqsApiError, type AqsClient } from '../client.js';
import type { ApiResponse, Organization, OrgMember } from '../types.js';

export class OrganizationsModule {
  constructor(private readonly client: AqsClient) {}

  /**
   * List user's organizations
   */
  public async list(): Promise<ApiResponse<Organization[]>> {
    return this.client.request<Organization[]>('/api/v1/organizations');
  }

  /**
   * Get one of your organizations by ID. The API has no single-organization
   * route; this filters `list()` and throws a 404 `AqsApiError` when the
   * organization is not one of yours.
   */
  public async get(orgId: string): Promise<ApiResponse<Organization>> {
    const res = await this.list();
    const org = res.data.find((o) => o.id === orgId);
    if (!org) {
      throw new AqsApiError(`Organization ${orgId} not found`, 404);
    }
    return { ...res, data: org };
  }

  /**
   * Create a new organization (`POST /api/v1/organizations/create`).
   */
  public async create(
    name: string,
    options: { slug?: string; type?: 'company' | 'educational' } = {},
  ): Promise<ApiResponse<Organization>> {
    return this.client.request<Organization>('/api/v1/organizations/create', {
      method: 'POST',
      body: { name, ...options },
    });
  }

  /**
   * List members of an organization (the `members` of
   * `GET /api/v1/organizations/:organizationId/team`).
   */
  public async listMembers(orgId: string): Promise<ApiResponse<OrgMember[]>> {
    const res = await this.client.request<{ members?: Omit<OrgMember, 'id'>[] }>(
      `/api/v1/organizations/${encodeURIComponent(orgId)}/team`,
    );
    return { ...res, data: (res.data.members ?? []).map((m) => ({ ...m, id: m.userId })) };
  }
}
