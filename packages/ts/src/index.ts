export { AqsClient, AqsApiError, VERSION, USER_AGENT } from './client.js';
export * from './types.js';
export { AuthModule } from './modules/auth.js';
export {
  ProjectsModule,
  ContainersSubModule,
  LoadBalancersSubModule,
  NetworkSubModule,
  PortsSubModule,
  RegistrySubModule,
  SubdomainsSubModule,
  TeamSubModule,
  TunnelsSubModule,
  VolumesSubModule,
  WebhooksSubModule,
  HibernationSubModule,
  ProjectTransfersSubModule,
  transferBundleConfirmText,
} from './modules/projects.js';
export {
  GlobalProjectsModule,
  GLOBAL_PROJECT_ID_PREFIX,
  isGlobalProjectId,
} from './modules/global-projects.js';
export type {
  GlobalProjectCounts,
  GlobalProjectBilling,
  GlobalProjectRegion,
  GlobalProjectSummary,
  GlobalProjectList,
  ListGlobalProjectsParams,
  CreateGlobalProjectParams,
  UpdateGlobalProjectParams,
  GlobalProjectChildType,
  GlobalManagedService,
  EnsureGlobalProjectChildParams,
  GlobalProjectChild,
  GlobalCanvasNode,
  GlobalEdgePath,
  GlobalCanvasEdge,
  GlobalCanvasLayout,
  GlobalCanvasRegion,
  GlobalCanvasGraph,
  GlobalLiveSnapshot,
  GlobalBillingBreakdown,
} from './modules/global-projects.js';
export { OrganizationsModule } from './modules/organizations.js';
export { DomainsModule } from './modules/domains.js';
export { GpuModule } from './modules/gpu.js';
export { BillingModule } from './modules/billing.js';
export { SystemModule } from './modules/system.js';
export { RegionsModule } from './modules/regions.js';
export { TemplatesModule } from './modules/templates.js';
export { CliModule } from './modules/cli.js';
export { GithubModule } from './modules/github.js';
export { MarketplaceModule } from './modules/marketplace.js';
export { CoursesModule } from './modules/courses.js';
export { SubaccountsModule } from './modules/subaccounts.js';
export { PlatformKeysModule } from './modules/platform-keys.js';
export {
  MailModule,
  MailMailboxesSubModule,
  MailPeopleSubModule,
  MailIdentitiesSubModule,
  MailMailboxKeysSubModule,
} from './modules/mail.js';
export type {
  MailApiKeyScope,
  MailAiFeature,
  MailThemePresetId,
  MailFontId,
  MailMailboxView,
  MailStorageView,
  MailMailboxesOverview,
  MailGrant,
  MailPersonView,
  MailIdentityView,
  MailApiKeyView,
  MailBrandSettings,
  MailAiSettings,
  CreateMailMailboxParams,
  UpdateMailMailboxParams,
  MailAddressDeliveryParams,
  CreateMailPersonParams,
  UpdateMailPersonParams,
  CreateMailIdentityParams,
  UpdateMailIdentityParams,
  CreateMailMailboxKeyParams,
} from './modules/mail.js';
export {
  MailboxClient,
  MailboxApiError,
  MailboxErrorCodes,
  isMailboxApiError,
  MailboxFoldersApi,
  MailboxThreadsApi,
  MailboxMessagesApi,
  MailboxDraftsApi,
  MailboxUploadsApi,
  MailboxBlockedApi,
} from './modules/mailbox.js';
export type {
  MailboxRole,
  MailboxFolderRole,
  MailboxThreadStatus,
  MailboxSendState,
  MailboxPresenceKind,
  MailboxAddress,
  MailboxRecipient,
  MailboxIdentity,
  MailboxGranted,
  MailboxFolder,
  MailboxMe,
  MailboxPerson,
  MailboxAttachment,
  MailboxBody,
  MailboxThreadSummary,
  MailboxMessage,
  MailboxNote,
  MailboxPresence,
  MailboxThread,
  MailboxThreadPage,
  MailboxMessagePage,
  MailboxChange,
  MailboxChanges,
  MailboxContact,
  MailboxUpload,
  MailboxStorage,
  MailboxSendResult,
  MailboxUpdateResult,
  MailboxFile,
  MailboxListQuery,
  MailboxPatch,
  MailboxAttachmentRef,
  MailboxComposeInput,
  MailboxSendInput,
  MailboxClientOptions,
  MailboxErrorCode,
} from './modules/mailbox.js';
export { ManagedModule, ManagedInstancesSubModule, ManagedDatabasesSubModule } from './modules/managed.js';
export type { WaitForOperationOptions } from './modules/managed.js';
export { ManagedRealtimeSubModule } from './modules/managed-realtime.js';
export type { ManagedRealtimePublishInput, ManagedRealtimeSendInput } from './modules/managed-realtime.js';
export { ManagedStreamsSubModule } from './modules/managed-streams.js';
export {
  ManagedErrorCodes,
  isManagedApiError,
  toSocketId,
  isE2EConnectionId,
  REALTIME_E2E_EVENT,
} from './modules/managed-core.js';
export type { ManagedErrorCode } from './modules/managed-core.js';
export * from './modules/managed-types.js';
export { InspectorSession, RealtimeInspectorError, describeInspectorClose } from './modules/managed-inspector.js';
export type {
  InspectorReady,
  InspectorEvent,
  InspectorFamily,
  InspectorFilter,
  InspectorCallbacks,
  InspectorConnectOptions,
  InspectorCloseInfo,
  InspectorWebSocket,
  InspectorWebSocketFactory,
} from './modules/managed-inspector.js';
export {
  AnalyticsModule,
  AnalyticsSitesSubModule,
  AnalyticsGoalsSubModule,
  AnalyticsFunnelsSubModule,
  AnalyticsSegmentsSubModule,
  AnalyticsSharesSubModule,
  AnalyticsKeysSubModule,
  AnalyticsSharedSubModule,
  AnalyticsErrorCodes,
} from './modules/analytics.js';
export type { AnalyticsErrorCode, AnalyticsQueryType, AnalyticsResultOf } from './modules/analytics.js';
export * from './modules/analytics-types.js';

export {
  ProjectMigrationsSubModule,
  MigrationBatchesModule,
  ProjectMovesModule,
  migrationBatchConfirmText,
} from './modules/migrations.js';
