package hubfly

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"
)

// GlobalProjectIDPrefix starts every global project id (gpj_<uuid>). Classic
// project ids start with "prj_".
const GlobalProjectIDPrefix = "gpj_"

// IsGlobalProjectID reports whether id is a global project id.
func IsGlobalProjectID(id string) bool { return strings.HasPrefix(id, GlobalProjectIDPrefix) }

// GlobalProjectsService manages global projects: one project across every
// region, shown on one canvas. A global project owns hidden regional "child"
// projects (prj_…), one per region and type, created on demand with
// EnsureChild; create resources with the usual product endpoints and the
// child's project id.
//
// Scoped and machine tokens get 403 GLOBAL_PROJECT_SCOPED_TOKEN; workspaces
// without the feature get 404 GLOBAL_PROJECTS_UNAVAILABLE (check with
// IsAPIErrorCode).
type GlobalProjectsService struct {
	client *Client
}

type GlobalProjectCounts struct {
	Cells        int `json:"cells"`
	RunningCells int `json:"runningCells"`
	Volumes      int `json:"volumes"`
	Boxes        int `json:"boxes"`
	Databases    int `json:"databases"`
	Realtime     int `json:"realtime"`
	Streams      int `json:"streams"`
	Storage      int `json:"storage"`
}

// GlobalProjectBilling holds dollar amounts as decimal strings.
type GlobalProjectBilling struct {
	// HourlyCost is the live burn, dollars per hour.
	HourlyCost string `json:"hourlyCost"`
	// MonthlyCost is the hourly burn × 730.
	MonthlyCost string `json:"monthlyCost"`
	// SpentAmount is the spend this UTC month.
	SpentAmount string `json:"spentAmount"`
	// TotalConsumed is the spend since creation.
	TotalConsumed string `json:"totalConsumed"`
}

type GlobalProjectRegion struct {
	ID       string  `json:"id"`
	Name     string  `json:"name"`
	Location *string `json:"location"`
}

type GlobalProjectPermissions struct {
	CanEdit          bool `json:"canEdit"`
	CanCreate        bool `json:"canCreate"`
	CanDelete        bool `json:"canDelete"`
	CanManageBilling bool `json:"canManageBilling"`
}

type GlobalProjectSummary struct {
	ID               string  `json:"id"`
	Kind             string  `json:"kind"` // "global"
	Name             string  `json:"name"`
	Status           string  `json:"status"`    // active | deleting
	Ownership        string  `json:"ownership"` // personal | organization
	OrganizationID   *string `json:"organizationId"`
	OrganizationName *string `json:"organizationName"`
	GroupID          *string `json:"groupId"`
	// Budget is the Monthly Cap in dollars; "-1.00" (or <= 0) when unlimited.
	Budget string `json:"budget"`
	// Regions holding Cells, Boxes or Storage (managed services never).
	Regions            []GlobalProjectRegion `json:"regions"`
	HasManagedServices bool                  `json:"hasManagedServices"`
	Counts             GlobalProjectCounts   `json:"counts"`
	// Billing is nil when the caller may not see billing.
	Billing     *GlobalProjectBilling    `json:"billing"`
	Permissions GlobalProjectPermissions `json:"permissions"`
	CreatedAt   time.Time                `json:"createdAt"`
	UpdatedAt   time.Time                `json:"updatedAt"`
}

type GlobalProjectList struct {
	// Enabled reports whether the caller may create a global project in the workspace.
	Enabled bool                   `json:"enabled"`
	Items   []GlobalProjectSummary `json:"items"`
}

type ListGlobalProjectsParams struct {
	// OrganizationID limits the list to one organization.
	OrganizationID string
}

type CreateGlobalProjectParams struct {
	Name           string `json:"name"`
	OrganizationID string `json:"organizationId,omitempty"`
	GroupID        string `json:"groupId,omitempty"`
	// Budget is the Monthly Cap in dollars, e.g. "50.00"; empty or "-1.00" for unlimited.
	Budget string `json:"budget,omitempty"`
}

// UpdateGlobalProjectParams sends only the fields that are set. Set GroupID
// to a pointer to "" (or use ClearGroup) to remove the project from its group.
type UpdateGlobalProjectParams struct {
	Name *string
	// Budget is the Monthly Cap in dollars; "-1.00" for unlimited.
	Budget     *string
	GroupID    *string
	ClearGroup bool
}

func (p UpdateGlobalProjectParams) MarshalJSON() ([]byte, error) {
	m := map[string]any{}
	if p.Name != nil {
		m["name"] = *p.Name
	}
	if p.Budget != nil {
		m["budget"] = *p.Budget
	}
	if p.ClearGroup || (p.GroupID != nil && *p.GroupID == "") {
		m["groupId"] = nil
	} else if p.GroupID != nil {
		m["groupId"] = *p.GroupID
	}
	return json.Marshal(m)
}

type EnsureGlobalProjectChildParams struct {
	// Type is cell, box, storage or managed.
	Type string `json:"type"`
	// RegionID is required for cell, box and storage.
	RegionID string `json:"regionId,omitempty"`
	// ManagedService (database, realtime or stream) for Type "managed":
	// Hubfly space places managed services, not a region.
	ManagedService string `json:"managedService,omitempty"`
}

type GlobalProjectChild struct {
	// ProjectID is the child project id: pass it to the existing product endpoints.
	ProjectID string `json:"projectId"`
	Type      string `json:"type"`
	// RegionID is the child's region, or "global" for managed services.
	RegionID string `json:"regionId"`
	// Created is true when this call created the child.
	Created bool `json:"created"`
}

// --- Canvas graph ---

type GlobalCanvasNode struct {
	// ID is stable and derived from the resource (container:<id>, managed:<id> …).
	ID          string  `json:"id"`
	Kind        string  `json:"kind"`
	ParentID    *string `json:"parentId"`
	Label       *string `json:"label"`
	Detail      *string `json:"detail"`
	Status      *string `json:"status"`
	RegionID    *string `json:"regionId"`
	ProjectID   *string `json:"projectId"`
	ProjectType *string `json:"projectType"`
	Href        *string `json:"href"`
	Icon        *string `json:"icon"`
	FolderID    *string `json:"folderId"`
	External    bool    `json:"external"`
}

// GlobalCanvasEdge.Path is "private" (inside one region's private network) or
// "public" (a public TLS endpoint). There is no private network between regions.
type GlobalCanvasEdge struct {
	ID     string  `json:"id"`
	Kind   string  `json:"kind"`
	Source string  `json:"source"`
	Target string  `json:"target"`
	Label  *string `json:"label"`
	Path   string  `json:"path"`
}

type GlobalCanvasRegionDisplay struct {
	Lat         float64 `json:"lat"`
	Lon         float64 `json:"lon"`
	City        *string `json:"city"`
	CountryCode *string `json:"countryCode"`
}

type GlobalCanvasRegion struct {
	ID       string                     `json:"id"`
	Name     string                     `json:"name"`
	Location *string                    `json:"location"`
	Display  *GlobalCanvasRegionDisplay `json:"display"`
	// ProbeSlug is the latency probe slug: https://htm-<slug>.hubfly.space/health.
	ProbeSlug *string `json:"probeSlug"`
	Products  struct {
		Cell    bool `json:"cell"`
		Box     bool `json:"box"`
		Storage bool `json:"storage"`
	} `json:"products"`
	// ActionsDisabled means the region is paused for new actions (capacity full).
	ActionsDisabled bool `json:"actionsDisabled"`
}

type GlobalCanvasChild struct {
	ProjectID string `json:"projectId"`
	Type      string `json:"type"`
	RegionID  string `json:"regionId"`
}

type GlobalCanvasGraph struct {
	GlobalProjectID string               `json:"globalProjectId"`
	Regions         []GlobalCanvasRegion `json:"regions"`
	Managed         struct {
		Database bool `json:"database"`
		Realtime bool `json:"realtime"`
		Stream   bool `json:"stream"`
	} `json:"managed"`
	Children []GlobalCanvasChild `json:"children"`
	Nodes    []GlobalCanvasNode  `json:"nodes"`
	Edges    []GlobalCanvasEdge  `json:"edges"`
	// Layout holds saved node positions and the viewport.
	Layout json.RawMessage `json:"layout"`
	// Annotations holds notes, frames, drawn edges, planned nodes and labels.
	Annotations json.RawMessage `json:"annotations"`
	Version     int             `json:"version"`
	CanManage   bool            `json:"canManage"`
	Truncated   bool            `json:"truncated"`
}

// --- Live snapshot ---

type GlobalLiveNode struct {
	// ID is the canvas node id.
	ID                    string   `json:"id"`
	Status                *string  `json:"status"`
	CPUPercent            *float64 `json:"cpuPercent"`
	MemoryPercent         *float64 `json:"memoryPercent"`
	NetworkBytesPerSecond *float64 `json:"networkBytesPerSecond"`
}

type GlobalLiveRegion struct {
	RegionID  string `json:"regionId"`
	Reachable bool   `json:"reachable"`
}

type GlobalLiveSnapshot struct {
	At      string             `json:"at"`
	Nodes   []GlobalLiveNode   `json:"nodes"`
	Regions []GlobalLiveRegion `json:"regions"`
}

// --- Billing breakdown (money in micro-USD: 1 USD = 1,000,000) ---

type GlobalBillingLine struct {
	NodeID       *string `json:"nodeId"`
	ResourceType string  `json:"resourceType"`
	ResourceID   string  `json:"resourceId"`
	Label        string  `json:"label"`
	// RegionID is a region id, or "global" for managed services.
	RegionID      string `json:"regionId"`
	MonthMicroUSD int64  `json:"monthMicroUsd"`
}

type GlobalBillingRegion struct {
	RegionID       string `json:"regionId"`
	Label          string `json:"label"`
	HourlyMicroUSD int64  `json:"hourlyMicroUsd"`
	MonthMicroUSD  int64  `json:"monthMicroUsd"`
}

type GlobalBillingFamily struct {
	// Family is compute, storage, managed, streams or other.
	Family        string `json:"family"`
	MonthMicroUSD int64  `json:"monthMicroUsd"`
}

type GlobalBillingDay struct {
	Day      string `json:"day"`
	MicroUSD int64  `json:"microUsd"`
}

type GlobalBillingBreakdown struct {
	Currency            string `json:"currency"`
	HourlyMicroUSD      int64  `json:"hourlyMicroUsd"`
	MonthToDateMicroUSD int64  `json:"monthToDateMicroUsd"`
	// ForecastMicroUSD is month-to-date plus the current burn until the end of the UTC month.
	ForecastMicroUSD int64 `json:"forecastMicroUsd"`
	// CapMicroUSD is the Monthly Cap, nil when unlimited.
	CapMicroUSD *int64 `json:"capMicroUsd"`
	// CapsAvailable reports whether a cap can be set now (every regional Scheduler enforces it).
	CapsAvailable bool                  `json:"capsAvailable"`
	PeriodStart   string                `json:"periodStart"`
	ResetsAt      string                `json:"resetsAt"`
	Regions       []GlobalBillingRegion `json:"regions"`
	Families      []GlobalBillingFamily `json:"families"`
	Top           []GlobalBillingLine   `json:"top"`
	// Daily is the spend per day this month, oldest first.
	Daily []GlobalBillingDay `json:"daily"`
}

// List returns the global projects the caller sees (personal and organizations), newest first.
func (s *GlobalProjectsService) List(ctx context.Context, params ListGlobalProjectsParams) (*Response[GlobalProjectList], error) {
	path := "/api/v1/global-projects"
	if params.OrganizationID != "" {
		path += "?" + url.Values{"organizationId": {params.OrganizationID}}.Encode()
	}
	return Request[GlobalProjectList](ctx, s.client, "GET", path, nil)
}

// Get returns a global project by ID.
func (s *GlobalProjectsService) Get(ctx context.Context, globalProjectID string) (*Response[GlobalProjectSummary], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s", url.PathEscape(globalProjectID))
	return Request[GlobalProjectSummary](ctx, s.client, "GET", path, nil)
}

// Create creates a global project.
func (s *GlobalProjectsService) Create(ctx context.Context, params CreateGlobalProjectParams) (*Response[GlobalProjectSummary], error) {
	return Request[GlobalProjectSummary](ctx, s.client, "POST", "/api/v1/global-projects/create", params)
}

// Update renames a global project, sets its Monthly Cap or moves it to a group.
func (s *GlobalProjectsService) Update(ctx context.Context, globalProjectID string, params UpdateGlobalProjectParams) (*Response[GlobalProjectSummary], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/update", url.PathEscape(globalProjectID))
	return Request[GlobalProjectSummary](ctx, s.client, "PUT", path, params)
}

// Delete removes an empty global project (409 GLOBAL_PROJECT_NOT_EMPTY while resources remain).
func (s *GlobalProjectsService) Delete(ctx context.Context, globalProjectID string) (*Response[map[string]bool], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/delete", url.PathEscape(globalProjectID))
	return Request[map[string]bool](ctx, s.client, "DELETE", path, nil)
}

// EnsureChild returns the hidden regional project that holds resources of
// params.Type in params.RegionID (or a managed service), creating it on first
// use. Create the resource with the usual product endpoint and the returned
// ProjectID.
func (s *GlobalProjectsService) EnsureChild(ctx context.Context, globalProjectID string, params EnsureGlobalProjectChildParams) (*Response[GlobalProjectChild], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/children/ensure", url.PathEscape(globalProjectID))
	return Request[GlobalProjectChild](ctx, s.client, "POST", path, params)
}

// Billing returns the live cost by region, family and resource, with the Monthly Cap.
func (s *GlobalProjectsService) Billing(ctx context.Context, globalProjectID string) (*Response[GlobalBillingBreakdown], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/billing", url.PathEscape(globalProjectID))
	return Request[GlobalBillingBreakdown](ctx, s.client, "GET", path, nil)
}

// Graph returns the canvas: regions, resources, links and the saved layout.
func (s *GlobalProjectsService) Graph(ctx context.Context, globalProjectID string) (*Response[GlobalCanvasGraph], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/graph", url.PathEscape(globalProjectID))
	return Request[GlobalCanvasGraph](ctx, s.client, "GET", path, nil)
}

// Live returns the live status and usage of the canvas nodes, and region reachability.
func (s *GlobalProjectsService) Live(ctx context.Context, globalProjectID string) (*Response[GlobalLiveSnapshot], error) {
	path := fmt.Sprintf("/api/v1/global-projects/%s/live", url.PathEscape(globalProjectID))
	return Request[GlobalLiveSnapshot](ctx, s.client, "GET", path, nil)
}
