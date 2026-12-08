import type { AqsClient } from '../client.js';
import type { ApiResponse, GpuInstance } from '../types.js';

export class GpuModule {
  constructor(private readonly client: AqsClient) {}

  /**
   * List a project's GPU instances (the `instances` of
   * `GET /api/v1/projects/:projectId/gpu`). GPU is not offered on AQS Cloud.
   */
  public async list(projectId: string): Promise<ApiResponse<GpuInstance[]>> {
    const res = await this.client.request<{ instances?: GpuInstance[] }>(
      `/api/v1/projects/${encodeURIComponent(projectId)}/gpu`,
    );
    return { ...res, data: res.data.instances ?? [] };
  }
}
