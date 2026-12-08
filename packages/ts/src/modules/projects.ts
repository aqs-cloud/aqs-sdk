import { AqsApiError, type AqsClient } from "../client.js";
import { ProjectMigrationsSubModule } from "./migrations.js";
import type {
  ApiResponse,
  Project,
  ProjectListPage,
  ListProjectsQuery,
  CreateProjectParams,
  Container,
  CreateContainerParams,
  ContainerEndpoint,
  CreateContainerEndpointParams,
  Volume,
  ProjectVolume,
  CreateVolumeParams,
  EnvVar,
  UpdateEnvResult,
  LoadBalancer,
  CreateLoadBalancerParams,
  UpdateLoadBalancerParams,
  CreateLoadBalancerTargetParams,
  CreateLoadBalancerDomainParams,
  NetworkAccess,
  NetworkAccessKey,
  NetworkFirewall,
  NetworkLog,
  NetworkProxy,
  ChallengeRouteType,
  ChallengeRoute,
  RouteChallengePolicy,
  UpdateChallengePolicyParams,
  CreatedChallengeBypassKey,
  ChallengeAnalytics,
  PortReservation,
  ReservePortParams,
  MapPortParams,
  RegistryCredential,
  CreateRegistryCredentialParams,
  RegistryImage,
  ImageScanResult,
  RegistryToken,
  RegistryWebhook,
  SubdomainReservation,
  CreateSubdomainParams,
  TeamMember,
  TeamInvitation,
  CreateTeamInvitationParams,
  ProjectTunnel,
  CreateTunnelParams,
  ProjectWebhook,
  CreateWebhookParams,
  HibernationStatus,
  HibernationPreview,
  ProjectTransferView,
  ProjectTransferPreview,
  ProjectTransferOtp,
  ProjectTransferList,
  ProjectTransferOfferView,
  ProjectTransferAcceptancePreview,
  ProjectTransferBundle,
  ProjectTransferDestinationParams,
  AcceptProjectTransferParams,
  CreateProjectTransferOtpParams,
  CreateProjectTransferParams,
  CreateProjectTransferBundleOtpParams,
  CreateProjectTransferBundleParams,
  ProjectHistoryEntry,
} from "../types.js";

export class ContainersSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(projectId: string): Promise<ApiResponse<Container[]>> {
    return this.client.request<Container[]>(
      `/api/v1/projects/${projectId}/containers`,
    );
  }

  public async get(
    projectId: string,
    containerId: string,
  ): Promise<ApiResponse<Container>> {
    return this.client.request<Container>(
      `/api/v1/projects/${projectId}/containers/${containerId}`,
    );
  }

  public async create(
    params: CreateContainerParams,
  ): Promise<ApiResponse<Container>> {
    const { projectId, image, environment, ...rest } = params;
    const source = rest.source ?? (image ? { type: "docker" as const, dockerImage: image } : undefined);
    if (!source) {
      throw new AqsApiError("containers.create needs `image` or `source`", 400);
    }
    const environmentVariables =
      rest.environmentVariables ??
      environment?.map((v) => ({ key: v.key, value: v.value ?? "", isSecret: v.isSecret }));
    return this.client.request<Container>(
      `/api/v1/projects/${projectId}/containers/create`,
      {
        method: "POST",
        body: {
          ...rest,
          source,
          resources: rest.resources ?? { cpu: 1, ram: 1024, storage: 4 },
          ...(environmentVariables ? { environmentVariables } : {}),
        },
      },
    );
  }

  public async delete(
    projectId: string,
    containerId: string,
  ): Promise<ApiResponse<unknown>> {
    return this.client.request<unknown>(
      `/api/v1/projects/${projectId}/containers/${containerId}/remove`,
      {
        method: "DELETE",
      },
    );
  }

  /** Start, stop or restart a container (`POST .../control`). */
  public async control(
    projectId: string,
    containerId: string,
    action: "start" | "stop" | "restart",
  ): Promise<ApiResponse<unknown>> {
    return this.client.request<unknown>(
      `/api/v1/projects/${projectId}/containers/${containerId}/control`,
      { method: "POST", body: { action } },
    );
  }

  public async restart(
    projectId: string,
    containerId: string,
  ): Promise<ApiResponse<unknown>> {
    return this.control(projectId, containerId, "restart");
  }

  /**
   * Publishes a container port. HTTP endpoints get a hostname under the
   * region's suffix (on AQS Cloud `<subdomain>.cell.rw1.aqscloud.online`);
   * TCP/UDP endpoints get a public port on the region's TCP host
   * (`tcp.rw1.aqscloud.online`).
   */
  public async createEndpoint(
    projectId: string,
    containerId: string,
    params: CreateContainerEndpointParams,
  ): Promise<ApiResponse<ContainerEndpoint>> {
    return this.client.request<ContainerEndpoint>(
      `/api/v1/projects/${projectId}/containers/${containerId}/network/endpoints/create`,
      { method: "POST", body: params },
    );
  }

  /** Removes a published endpoint. */
  public async removeEndpoint(
    projectId: string,
    containerId: string,
    endpointId: string,
  ): Promise<ApiResponse<unknown>> {
    return this.client.request<unknown>(
      `/api/v1/projects/${projectId}/containers/${containerId}/network/endpoints/${endpointId}/remove`,
      { method: "POST" },
    );
  }
}

export class LoadBalancersSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(projectId: string): Promise<ApiResponse<LoadBalancer[]>> {
    return this.client.request<LoadBalancer[]>(
      `/api/v1/projects/${projectId}/load-balancers`,
    );
  }

  public async get(
    projectId: string,
    lbId: string,
  ): Promise<ApiResponse<LoadBalancer>> {
    return this.client.request<LoadBalancer>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}`,
    );
  }

  public async create(
    params: CreateLoadBalancerParams,
  ): Promise<ApiResponse<LoadBalancer>> {
    return this.client.request<LoadBalancer>(
      `/api/v1/projects/${params.projectId}/load-balancers/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async update(
    projectId: string,
    lbId: string,
    params: UpdateLoadBalancerParams,
  ): Promise<ApiResponse<LoadBalancer>> {
    return this.client.request<LoadBalancer>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/update`,
      {
        method: "PUT",
        body: params,
      },
    );
  }

  public async delete(
    projectId: string,
    lbId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/delete`,
      {
        method: "DELETE",
      },
    );
  }

  public async sync(
    projectId: string,
    lbId: string,
  ): Promise<ApiResponse<{ synced: boolean }>> {
    return this.client.request<{ synced: boolean }>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/sync`,
      { method: 'POST' },
    );
  }

  public async createTarget(
    projectId: string,
    lbId: string,
    params: CreateLoadBalancerTargetParams,
  ): Promise<ApiResponse<LoadBalancer>> {
    return this.client.request<LoadBalancer>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/targets/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async deleteTarget(
    projectId: string,
    lbId: string,
    targetId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/targets/${targetId}/delete`,
      { method: "DELETE" },
    );
  }

  public async createDomain(
    projectId: string,
    lbId: string,
    params: CreateLoadBalancerDomainParams,
  ): Promise<ApiResponse<LoadBalancer>> {
    return this.client.request<LoadBalancer>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/domains/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async deleteDomain(
    projectId: string,
    lbId: string,
    domainId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/load-balancers/${lbId}/domains/${domainId}/delete`,
      { method: "DELETE" },
    );
  }
}

export class NetworkSubModule {
  constructor(private readonly client: AqsClient) {}

  public async get(projectId: string): Promise<ApiResponse<NetworkAccess>> {
    return this.client.request<NetworkAccess>(
      `/api/v1/projects/${projectId}/network`,
    );
  }

  public async getAccess(
    projectId: string,
  ): Promise<ApiResponse<NetworkAccess>> {
    return this.client.request<NetworkAccess>(
      `/api/v1/projects/${projectId}/network/access`,
    );
  }

  public async createAccessKey(
    projectId: string,
    name: string,
  ): Promise<ApiResponse<NetworkAccessKey>> {
    return this.client.request<NetworkAccessKey>(
      `/api/v1/projects/${projectId}/network/access/keys/create`,
      {
        method: "POST",
        body: { name },
      },
    );
  }

  public async revokeAccessKey(
    projectId: string,
    keyId: string,
  ): Promise<ApiResponse<{ revoked: boolean }>> {
    return this.client.request<{ revoked: boolean }>(
      `/api/v1/projects/${projectId}/network/access/keys/revoke`,
      {
        method: "POST",
        body: { keyId },
      },
    );
  }

  public async getFirewall(
    projectId: string,
  ): Promise<ApiResponse<NetworkFirewall>> {
    return this.client.request<NetworkFirewall>(
      `/api/v1/projects/${projectId}/network/firewall`,
    );
  }

  public async updateFirewall(
    projectId: string,
    firewall: NetworkFirewall,
  ): Promise<ApiResponse<NetworkFirewall>> {
    return this.client.request<NetworkFirewall>(
      `/api/v1/projects/${projectId}/network/firewall/update`,
      {
        method: "POST",
        body: firewall,
      },
    );
  }

  public async getLogs(projectId: string): Promise<ApiResponse<NetworkLog[]>> {
    return this.client.request<NetworkLog[]>(
      `/api/v1/projects/${projectId}/network/logs`,
    );
  }

  public async getProxy(projectId: string): Promise<ApiResponse<NetworkProxy>> {
    return this.client.request<NetworkProxy>(
      `/api/v1/projects/${projectId}/network/proxy`,
    );
  }

  public async listChallengeRoutes(
    projectId: string,
  ): Promise<ApiResponse<{ routes: ChallengeRoute[] }>> {
    return this.client.request<{ routes: ChallengeRoute[] }>(
      `/api/v1/projects/${projectId}/network/challenge/routes`,
    );
  }

  public async getChallengePolicy(
    projectId: string,
    routeType: ChallengeRouteType,
    routeId: string,
  ): Promise<ApiResponse<{ policy: RouteChallengePolicy | null }>> {
    return this.client.request<{ policy: RouteChallengePolicy | null }>(
      `/api/v1/projects/${projectId}/network/challenge?routeType=${encodeURIComponent(routeType)}&routeId=${encodeURIComponent(routeId)}`,
    );
  }

  public async updateChallengePolicy(
    projectId: string,
    routeType: ChallengeRouteType,
    routeId: string,
    config: UpdateChallengePolicyParams,
  ): Promise<ApiResponse<RouteChallengePolicy>> {
    return this.client.request<RouteChallengePolicy>(
      `/api/v1/projects/${projectId}/network/challenge/update`,
      { method: "PUT", body: { routeType, routeId, config } },
    );
  }

  public async createChallengeBypassKey(
    projectId: string,
    policyId: string,
    name: string,
    allowedPaths: string[] = [],
    expiresAt?: string | null,
  ): Promise<ApiResponse<CreatedChallengeBypassKey>> {
    return this.client.request<CreatedChallengeBypassKey>(
      `/api/v1/projects/${projectId}/network/challenge/keys/create`,
      { method: "POST", body: { policyId, name, allowedPaths, expiresAt } },
    );
  }

  public async revokeChallengeBypassKey(
    projectId: string,
    policyId: string,
    keyId: string,
  ): Promise<ApiResponse<{ revoked: boolean }>> {
    return this.client.request<{ revoked: boolean }>(
      `/api/v1/projects/${projectId}/network/challenge/keys/revoke`,
      { method: "POST", body: { policyId, keyId } },
    );
  }

  public async retryChallengePolicy(
    projectId: string,
    policyId: string,
  ): Promise<ApiResponse<RouteChallengePolicy>> {
    return this.client.request<RouteChallengePolicy>(
      `/api/v1/projects/${projectId}/network/challenge/retry`,
      { method: "POST", body: { policyId } },
    );
  }

  public async getChallengeAnalytics(
    projectId: string,
    domain: string,
    range: "24h" | "7d" | "30d" = "24h",
  ): Promise<ApiResponse<ChallengeAnalytics>> {
    return this.client.request<ChallengeAnalytics>(
      `/api/v1/projects/${projectId}/network/challenge/analytics?domain=${encodeURIComponent(domain)}&range=${range}`,
    );
  }
}

export class PortsSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(
    projectId: string,
  ): Promise<ApiResponse<PortReservation[]>> {
    return this.client.request<PortReservation[]>(
      `/api/v1/projects/${projectId}/ports`,
    );
  }

  public async reserve(
    projectId: string,
    params: ReservePortParams,
  ): Promise<ApiResponse<PortReservation>> {
    return this.client.request<PortReservation>(
      `/api/v1/projects/${projectId}/ports/reserve`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async remove(
    projectId: string,
    reservationId: string,
  ): Promise<ApiResponse<{ removed: boolean }>> {
    return this.client.request<{ removed: boolean }>(
      `/api/v1/projects/${projectId}/ports/${reservationId}`,
      {
        method: "DELETE",
      },
    );
  }

  public async map(
    projectId: string,
    reservationId: string,
    params: MapPortParams,
  ): Promise<ApiResponse<PortReservation>> {
    return this.client.request<PortReservation>(
      `/api/v1/projects/${projectId}/ports/${reservationId}/map`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async unmap(
    projectId: string,
    reservationId: string,
  ): Promise<ApiResponse<PortReservation>> {
    return this.client.request<PortReservation>(
      `/api/v1/projects/${projectId}/ports/${reservationId}/unmap`,
      {
        method: "POST",
      },
    );
  }
}

export class RegistrySubModule {
  constructor(private readonly client: AqsClient) {}

  public async listCredentials(
    projectId: string,
  ): Promise<ApiResponse<RegistryCredential[]>> {
    return this.client.request<RegistryCredential[]>(
      `/api/v1/projects/${projectId}/registry-credentials`,
    );
  }

  public async createCredential(
    projectId: string,
    params: CreateRegistryCredentialParams,
  ): Promise<ApiResponse<RegistryCredential>> {
    return this.client.request<RegistryCredential>(
      `/api/v1/projects/${projectId}/registry-credentials/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async deleteCredential(
    projectId: string,
    credentialId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/registry-credentials/${credentialId}/delete`,
      { method: "DELETE" },
    );
  }

  public async listImages(
    projectId: string,
  ): Promise<ApiResponse<RegistryImage[]>> {
    return this.client.request<RegistryImage[]>(
      `/api/v1/projects/${projectId}/registry/images`,
    );
  }

  public async getImage(
    projectId: string,
    imageId: string,
  ): Promise<ApiResponse<RegistryImage>> {
    return this.client.request<RegistryImage>(
      `/api/v1/projects/${projectId}/registry/images/${imageId}`,
    );
  }

  public async deleteImage(
    projectId: string,
    imageId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/registry/images/${imageId}/delete`,
      {
        method: "DELETE",
      },
    );
  }

  public async getScan(
    projectId: string,
    imageId: string,
  ): Promise<ApiResponse<ImageScanResult>> {
    return this.client.request<ImageScanResult>(
      `/api/v1/projects/${projectId}/registry/images/${imageId}/scan`,
    );
  }

  public async triggerScan(
    projectId: string,
    imageId: string,
  ): Promise<ApiResponse<ImageScanResult>> {
    return this.client.request<ImageScanResult>(
      `/api/v1/projects/${projectId}/registry/images/${imageId}/scan/trigger`,
      { method: 'POST' },
    );
  }
}

export class SubdomainsSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(
    projectId: string,
  ): Promise<ApiResponse<SubdomainReservation[]>> {
    return this.client.request<SubdomainReservation[]>(
      `/api/v1/projects/${projectId}/subdomains`,
    );
  }

  public async reserve(
    projectId: string,
    params: CreateSubdomainParams,
  ): Promise<ApiResponse<SubdomainReservation>> {
    return this.client.request<SubdomainReservation>(
      `/api/v1/projects/${projectId}/subdomains/reserve`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async remove(
    projectId: string,
    subdomainId: string,
  ): Promise<ApiResponse<{ removed: boolean }>> {
    return this.client.request<{ removed: boolean }>(
      `/api/v1/projects/${projectId}/subdomains/${subdomainId}`,
      {
        method: "DELETE",
      },
    );
  }
}

export class TeamSubModule {
  constructor(private readonly client: AqsClient) {}

  public async get(projectId: string): Promise<ApiResponse<TeamMember[]>> {
    return this.client.request<TeamMember[]>(
      `/api/v1/projects/${projectId}/team`,
    );
  }

  public async createInvitation(
    projectId: string,
    params: CreateTeamInvitationParams,
  ): Promise<ApiResponse<TeamInvitation>> {
    return this.client.request<TeamInvitation>(
      `/api/v1/projects/${projectId}/team/invitations/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async revokeInvitation(
    projectId: string,
    invitationId: string,
  ): Promise<ApiResponse<{ revoked: boolean }>> {
    return this.client.request<{ revoked: boolean }>(
      `/api/v1/projects/${projectId}/team/invitations/${invitationId}/revoke`,
      { method: "DELETE" },
    );
  }

  public async removeMember(
    projectId: string,
    userId: string,
  ): Promise<ApiResponse<{ removed: boolean }>> {
    return this.client.request<{ removed: boolean }>(
      `/api/v1/projects/${projectId}/team/members/${userId}/remove`,
      {
        method: "DELETE",
      },
    );
  }
}

export class TunnelsSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(projectId: string): Promise<ApiResponse<ProjectTunnel[]>> {
    return this.client.request<ProjectTunnel[]>(
      `/api/v1/projects/${projectId}/tunnels`,
    );
  }

  public async create(
    projectId: string,
    params: CreateTunnelParams,
  ): Promise<ApiResponse<ProjectTunnel>> {
    return this.client.request<ProjectTunnel>(
      `/api/v1/projects/${projectId}/tunnels/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async delete(
    projectId: string,
    tunnelId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/tunnels/${tunnelId}/delete`,
      {
        method: "DELETE",
      },
    );
  }
}

export class VolumesSubModule {
  constructor(private readonly client: AqsClient) {}

  /**
   * Lists the project's volumes. The API has no volume list route; this reads
   * `volumes` from the project details (`GET /api/v1/projects/:projectId`).
   */
  public async list(projectId: string): Promise<ApiResponse<ProjectVolume[]>> {
    const res = await this.client.request<{ volumes?: ProjectVolume[] }>(
      `/api/v1/projects/${projectId}`,
    );
    return { ...res, data: res.data.volumes ?? [] };
  }

  public async get(
    projectId: string,
    volumeId: string,
  ): Promise<ApiResponse<Volume>> {
    return this.client.request<Volume>(
      `/api/v1/projects/${projectId}/volumes/${volumeId}`,
    );
  }

  public async create(
    params: CreateVolumeParams,
  ): Promise<ApiResponse<Volume>> {
    return this.client.request<Volume>(
      `/api/v1/projects/${params.projectId}/volumes/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async remove(
    projectId: string,
    volumeId: string,
  ): Promise<ApiResponse<{ removed: boolean }>> {
    return this.client.request<{ removed: boolean }>(
      `/api/v1/projects/${projectId}/volumes/${volumeId}/remove`,
      {
        method: "DELETE",
      },
    );
  }
}

export class WebhooksSubModule {
  constructor(private readonly client: AqsClient) {}

  public async list(projectId: string): Promise<ApiResponse<ProjectWebhook[]>> {
    return this.client.request<ProjectWebhook[]>(
      `/api/v1/projects/${projectId}/webhooks`,
    );
  }

  public async create(
    projectId: string,
    params: CreateWebhookParams,
  ): Promise<ApiResponse<ProjectWebhook>> {
    return this.client.request<ProjectWebhook>(
      `/api/v1/projects/${projectId}/webhooks/create`,
      {
        method: "POST",
        body: params,
      },
    );
  }

  public async remove(
    projectId: string,
    webhookId: string,
  ): Promise<ApiResponse<{ removed: boolean }>> {
    return this.client.request<{ removed: boolean }>(
      `/api/v1/projects/${projectId}/webhooks/${webhookId}`,
      {
        method: "DELETE",
      },
    );
  }
}

export class HibernationSubModule {
  constructor(private readonly client: AqsClient) {}

  public async hibernate(
    projectId: string,
  ): Promise<ApiResponse<HibernationStatus>> {
    return this.client.request<HibernationStatus>(
      `/api/v1/projects/${projectId}/hibernation/hibernate`,
      { method: 'POST' },
    );
  }

  public async preview(
    projectId: string,
  ): Promise<ApiResponse<HibernationPreview>> {
    return this.client.request<HibernationPreview>(
      `/api/v1/projects/${projectId}/hibernation/preview`,
    );
  }

  public async restore(
    projectId: string,
  ): Promise<ApiResponse<HibernationStatus>> {
    return this.client.request<HibernationStatus>(
      `/api/v1/projects/${projectId}/hibernation/restore`,
      { method: 'POST' },
    );
  }
}

/** The confirmation text a bundle transfer needs: `TRANSFER <n> PROJECTS`. */
export function transferBundleConfirmText(projectCount: number): string {
  return `TRANSFER ${projectCount} PROJECTS`;
}

/**
 * Project transfers: give a project to another AQS account or an
 * organization. The sender previews, gets an emailed code and creates the
 * offer; the recipient opens the emailed token, previews a destination and
 * accepts. The owner changes at the next full hour.
 *
 * Writes (`createOtp`, `create`, `cancel`, `accept`, `decline` and the bundle
 * calls) need a signed-in dashboard session: API keys and access tokens get
 * `403 MOVE_SESSION_REQUIRED`. Reads accept tokens.
 */
export class ProjectTransfersSubModule {
  constructor(private readonly client: AqsClient) {}

  /** The project's open transfer, or its latest one; null when it never had one. */
  public async get(
    projectId: string,
  ): Promise<ApiResponse<ProjectTransferView | null>> {
    return this.client.request<ProjectTransferView | null>(
      `/api/v1/projects/${projectId}/transfer`,
    );
  }

  /** What a transfer would move and revoke, and what blocks it (sender only). */
  public async preview(
    projectId: string,
  ): Promise<ApiResponse<ProjectTransferPreview>> {
    return this.client.request<ProjectTransferPreview>(
      `/api/v1/projects/${projectId}/transfer/preview`,
    );
  }

  /** Emails the sender a confirmation code bound to this project and recipient. */
  public async createOtp(
    projectId: string,
    params: CreateProjectTransferOtpParams,
  ): Promise<ApiResponse<ProjectTransferOtp>> {
    return this.client.request<ProjectTransferOtp>(
      `/api/v1/projects/${projectId}/transfer/otp/create`,
      { method: "POST", body: params },
    );
  }

  /**
   * Offers the project to an email address. The response is the same whether
   * or not the address has an AQS account.
   */
  public async create(
    projectId: string,
    params: CreateProjectTransferParams,
  ): Promise<ApiResponse<ProjectTransferView>> {
    return this.client.request<ProjectTransferView>(
      `/api/v1/projects/${projectId}/transfer/create`,
      { method: "POST", body: params },
    );
  }

  /**
   * Cancels the open offer, or an accepted transfer whose owner change has
   * not started. An accepted transfer may still read `accepted` while its job
   * rolls back; poll `get`.
   */
  public async cancel(
    projectId: string,
  ): Promise<ApiResponse<ProjectTransferView>> {
    return this.client.request<ProjectTransferView>(
      `/api/v1/projects/${projectId}/transfer/cancel`,
      { method: "POST", body: {} },
    );
  }

  /** Offers waiting for you (without tokens) and transfers you started. */
  public async list(): Promise<ApiResponse<ProjectTransferList>> {
    return this.client.request<ProjectTransferList>("/api/v1/project-transfers");
  }

  /**
   * The offer behind an emailed token. Unknown tokens, offers for another
   * email address and closed offers all answer `404 TRANSFER_NOT_FOUND`.
   */
  public async getOffer(
    token: string,
  ): Promise<ApiResponse<ProjectTransferOfferView>> {
    return this.client.request<ProjectTransferOfferView>(
      `/api/v1/project-transfers/${encodeURIComponent(token)}`,
    );
  }

  /** What accepting into a destination costs and requires (recipient only). */
  public async previewAcceptance(
    token: string,
    params: ProjectTransferDestinationParams,
  ): Promise<ApiResponse<ProjectTransferAcceptancePreview>> {
    const search = new URLSearchParams({ destinationType: params.destinationType });
    if (params.destinationId) search.set("destinationId", params.destinationId);
    for (const id of params.transferIds ?? []) search.append("transferIds", id);
    return this.client.request<ProjectTransferAcceptancePreview>(
      `/api/v1/project-transfers/${encodeURIComponent(token)}/preview?${search}`,
    );
  }

  /** Accepts the offer (or part of a bundle) into your account or an organization. */
  public async accept(
    token: string,
    params: AcceptProjectTransferParams,
  ): Promise<ApiResponse<ProjectTransferView[]>> {
    return this.client.request<ProjectTransferView[]>(
      `/api/v1/project-transfers/${encodeURIComponent(token)}/accept`,
      { method: "POST", body: params },
    );
  }

  /** Declines every open project of the offer. */
  public async decline(
    token: string,
  ): Promise<ApiResponse<{ declined: true }>> {
    return this.client.request<{ declined: true }>(
      `/api/v1/project-transfers/${encodeURIComponent(token)}/decline`,
      { method: "POST", body: {} },
    );
  }

  /** Emails the sender a code bound to these projects and recipient. */
  public async createBundleOtp(
    params: CreateProjectTransferBundleOtpParams,
  ): Promise<ApiResponse<ProjectTransferOtp>> {
    return this.client.request<ProjectTransferOtp>(
      "/api/v1/project-transfers/bundles/otp/create",
      { method: "POST", body: params },
    );
  }

  /** Offers several projects to one address with a single token. */
  public async createBundle(
    params: CreateProjectTransferBundleParams,
  ): Promise<ApiResponse<ProjectTransferBundle>> {
    return this.client.request<ProjectTransferBundle>(
      "/api/v1/project-transfers/bundles/create",
      { method: "POST", body: params },
    );
  }
}

export class ProjectsModule {
  public readonly containers: ContainersSubModule;
  public readonly loadBalancers: LoadBalancersSubModule;
  public readonly network: NetworkSubModule;
  public readonly ports: PortsSubModule;
  public readonly registry: RegistrySubModule;
  public readonly subdomains: SubdomainsSubModule;
  public readonly team: TeamSubModule;
  public readonly tunnels: TunnelsSubModule;
  public readonly volumes: VolumesSubModule;
  public readonly webhooks: WebhooksSubModule;
  public readonly hibernation: HibernationSubModule;
  /** Give a project to another account or organization. */
  public readonly migration: ProjectMigrationsSubModule;
 public readonly transfers: ProjectTransfersSubModule;

  constructor(private readonly client: AqsClient) {
    this.containers = new ContainersSubModule(client);
    this.loadBalancers = new LoadBalancersSubModule(client);
    this.network = new NetworkSubModule(client);
    this.ports = new PortsSubModule(client);
    this.registry = new RegistrySubModule(client);
    this.subdomains = new SubdomainsSubModule(client);
    this.team = new TeamSubModule(client);
    this.tunnels = new TunnelsSubModule(client);
    this.volumes = new VolumesSubModule(client);
    this.webhooks = new WebhooksSubModule(client);
    this.hibernation = new HibernationSubModule(client);
    this.transfers = new ProjectTransfersSubModule(client);
    this.migration = new ProjectMigrationsSubModule(client);
  }

  /**
   * One page of the projects the caller can see (`{ items, page, pageSize, total, pageCount }`).
   */
  public async list(query: ListProjectsQuery = {}): Promise<ApiResponse<ProjectListPage>> {
    return this.client.request<ProjectListPage>("/api/v1/projects", {
      query: { ...query },
    });
  }

  /**
   * Get project by ID
   */
  public async get(projectId: string): Promise<ApiResponse<Project>> {
    return this.client.request<Project>(`/api/v1/projects/${projectId}`);
  }

  /**
   * Create a new project
   */
  public async create(
    params: CreateProjectParams,
  ): Promise<ApiResponse<Project>> {
    const { region, regionId, type, ...rest } = params;
    const resolvedRegion = regionId ?? region;
    return this.client.request<Project>("/api/v1/projects/create", {
      method: "POST",
      body: {
        ...rest,
        type: type ?? "cell",
        ...(resolvedRegion ? { regionId: resolvedRegion } : {}),
      },
    });
  }

  /**
   * Delete a project
   */
  public async delete(
    projectId: string,
  ): Promise<ApiResponse<{ deleted: boolean }>> {
    return this.client.request<{ deleted: boolean }>(
      `/api/v1/projects/${projectId}/delete`,
      {
        method: "DELETE",
      },
    );
  }

  /**
   * Transfers and region moves of a project, newest first
   */
  public async history(
    projectId: string,
  ): Promise<ApiResponse<{ entries: ProjectHistoryEntry[] }>> {
    return this.client.request<{ entries: ProjectHistoryEntry[] }>(
      `/api/v1/projects/${projectId}/history`,
    );
  }

  /**
   * List volumes attached to a project (convenience shortcut)
   */
  public async listVolumes(projectId: string): Promise<ApiResponse<ProjectVolume[]>> {
    return this.volumes.list(projectId);
  }

  /**
   * Create a new volume for a project (convenience shortcut)
   */
  public async createVolume(
    params: CreateVolumeParams,
  ): Promise<ApiResponse<Volume>> {
    return this.volumes.create(params);
  }

  /**
   * Get project environment variables
   */
  public async getEnv(projectId: string): Promise<ApiResponse<EnvVar[]>> {
    return this.client.request<EnvVar[]>(`/api/v1/projects/${projectId}/env`);
  }

  /**
   * Replace the project's environment variables (`POST .../env/update`).
   * Variables left out are removed; running containers are redeployed.
   */
  public async updateEnv(
    projectId: string,
    env: EnvVar[],
  ): Promise<ApiResponse<UpdateEnvResult>> {
    return this.client.request<UpdateEnvResult>(
      `/api/v1/projects/${projectId}/env/update`,
      {
        method: "POST",
        body: {
          envVars: env.map((v) => ({
            ...(v.id ? { id: v.id } : {}),
            key: v.key,
            value: v.value ?? "",
            isSecret: v.isSecret ?? false,
          })),
        },
      },
    );
  }
}
