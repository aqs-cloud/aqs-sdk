import type { AqsClient } from '../client.js';
import type { ApiResponse } from '../types.js';

export class MarketplaceModule {
  constructor(private readonly client: AqsClient) {}

  public async getTemplates(): Promise<ApiResponse<unknown[]>> {
    return this.client.request<unknown[]>('/api/v1/marketplace/templates');
  }
}
