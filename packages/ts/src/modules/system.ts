import type { AqsClient } from '../client.js';
import type { ApiResponse, SystemHealth } from '../types.js';

export class SystemModule {
  constructor(private readonly client: AqsClient) {}

  /**
   * Health check endpoint (`GET /api/v1/system/health`)
   */
  public async getHealth(): Promise<ApiResponse<SystemHealth>> {
    return this.client.request<SystemHealth>('/api/v1/system/health');
  }
}
