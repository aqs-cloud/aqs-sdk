package hubfly

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
)

func TestGlobalProjectEndpoints(t *testing.T) {
	const g = "gpj_1"
	const base = "/api/v1/global-projects/" + g
	name := "shop-2"
	cases := []struct {
		name   string
		call   func(ctx context.Context, c *Client) error
		method string
		path   string
		query  map[string][]string
		body   string // expected JSON, "" for none
	}{
		{"list", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.List(ctx, ListGlobalProjectsParams{}))
		}, "GET", "/api/v1/global-projects", nil, ""},
		{"list organization", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.List(ctx, ListGlobalProjectsParams{OrganizationID: "org_1"}))
		}, "GET", "/api/v1/global-projects", map[string][]string{"organizationId": {"org_1"}}, ""},
		{"get", func(ctx context.Context, c *Client) error { return errOf(c.GlobalProjects.Get(ctx, g)) }, "GET", base, nil, ""},
		{"create", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.Create(ctx, CreateGlobalProjectParams{Name: "shop", OrganizationID: "org_1", Budget: "50.00"}))
		}, "POST", "/api/v1/global-projects/create", nil, `{"name":"shop","organizationId":"org_1","budget":"50.00"}`},
		{"update", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.Update(ctx, g, UpdateGlobalProjectParams{Name: &name}))
		}, "PUT", base + "/update", nil, `{"name":"shop-2"}`},
		{"update clear group", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.Update(ctx, g, UpdateGlobalProjectParams{ClearGroup: true}))
		}, "PUT", base + "/update", nil, `{"groupId":null}`},
		{"delete", func(ctx context.Context, c *Client) error { return errOf(c.GlobalProjects.Delete(ctx, g)) }, "DELETE", base + "/delete", nil, ""},
		{"ensure cell", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.EnsureChild(ctx, g, EnsureGlobalProjectChildParams{Type: "cell", RegionID: "eu1"}))
		}, "POST", base + "/children/ensure", nil, `{"type":"cell","regionId":"eu1"}`},
		{"ensure managed", func(ctx context.Context, c *Client) error {
			return errOf(c.GlobalProjects.EnsureChild(ctx, g, EnsureGlobalProjectChildParams{Type: "managed", ManagedService: "database"}))
		}, "POST", base + "/children/ensure", nil, `{"type":"managed","managedService":"database"}`},
		{"billing", func(ctx context.Context, c *Client) error { return errOf(c.GlobalProjects.Billing(ctx, g)) }, "GET", base + "/billing", nil, ""},
		{"graph", func(ctx context.Context, c *Client) error { return errOf(c.GlobalProjects.Graph(ctx, g)) }, "GET", base + "/graph", nil, ""},
		{"live", func(ctx context.Context, c *Client) error { return errOf(c.GlobalProjects.Live(ctx, g)) }, "GET", base + "/live", nil, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fake, c := newFakeManagedAPI(t, func(r recordedRequest) (int, string) {
				return 200, `{"ok":true,"data":{},"meta":{"requestId":"req_1","timestamp":"t"}}`
			})
			if err := tc.call(context.Background(), c); err != nil {
				t.Fatalf("call: %v", err)
			}
			reqs := fake.all()
			if len(reqs) != 1 {
				t.Fatalf("got %d requests", len(reqs))
			}
			r := reqs[0]
			if r.Method != tc.method || r.Path != tc.path {
				t.Errorf("got %s %s, want %s %s", r.Method, r.Path, tc.method, tc.path)
			}
			query := tc.query
			if query == nil {
				query = map[string][]string{}
			}
			if !reflect.DeepEqual(r.Query, query) {
				t.Errorf("query %v, want %v", r.Query, query)
			}
			if tc.body == "" {
				if r.Body != "" {
					t.Errorf("unexpected body %s", r.Body)
				}
				return
			}
			var got, want any
			if err := json.Unmarshal([]byte(r.Body), &got); err != nil {
				t.Fatalf("body %q: %v", r.Body, err)
			}
			_ = json.Unmarshal([]byte(tc.body), &want)
			if !reflect.DeepEqual(got, want) {
				t.Errorf("body %s, want %s", r.Body, tc.body)
			}
		})
	}
}

func TestGlobalProjectDecodesSummaryChildAndErrors(t *testing.T) {
	_, c := newFakeManagedAPI(t, func(r recordedRequest) (int, string) {
		switch {
		case r.Method == "GET" && r.Path == "/api/v1/global-projects":
			return 200, `{"ok":true,"data":{"enabled":true,"items":[{"id":"gpj_1","kind":"global","name":"shop","status":"active","ownership":"personal","organizationId":null,"organizationName":null,"groupId":null,"budget":"-1.00","regions":[{"id":"eu1","name":"EU 1","location":"Germany"}],"hasManagedServices":true,"counts":{"cells":2,"runningCells":1,"volumes":0,"boxes":0,"databases":1,"realtime":0,"streams":0,"storage":0},"billing":{"hourlyCost":"0.01","monthlyCost":"7.30","spentAmount":"1.00","totalConsumed":"2.00"},"permissions":{"canEdit":true,"canCreate":true,"canDelete":true,"canManageBilling":true},"createdAt":"2026-11-01T00:00:00.000Z","updatedAt":"2026-11-02T00:00:00.000Z"}]},"meta":{"requestId":"r","timestamp":"t"}}`
		case r.Method == "POST":
			return 200, `{"ok":true,"data":{"projectId":"prj_9","type":"cell","regionId":"eu1","created":true},"meta":{"requestId":"r","timestamp":"t"}}`
		case r.Method == "GET" && r.Path == "/api/v1/global-projects/gpj_1/billing":
			return 200, `{"ok":true,"data":{"currency":"USD","hourlyMicroUsd":10000,"monthToDateMicroUsd":1000000,"forecastMicroUsd":7300000,"capMicroUsd":null,"capsAvailable":false,"periodStart":"p","resetsAt":"r","regions":[],"families":[{"family":"compute","monthMicroUsd":5}],"top":[],"daily":[{"day":"2026-11-01","microUsd":3}]},"meta":{"requestId":"r","timestamp":"t"}}`
		}
		return 409, `{"ok":false,"error":{"code":"GLOBAL_PROJECT_NOT_EMPTY","message":"Remove resources first"},"meta":{"requestId":"req_9"}}`
	})
	ctx := context.Background()

	list, err := c.GlobalProjects.List(ctx, ListGlobalProjectsParams{})
	if err != nil || !list.Data.Enabled || len(list.Data.Items) != 1 {
		t.Fatalf("list %+v, %v", list, err)
	}
	p := list.Data.Items[0]
	if p.Kind != "global" || p.Budget != "-1.00" || len(p.Regions) != 1 || p.Regions[0].ID != "eu1" || p.Counts.Databases != 1 || p.Billing == nil || p.Billing.MonthlyCost != "7.30" || p.OrganizationID != nil || p.CreatedAt.IsZero() {
		t.Fatalf("summary %+v", p)
	}

	child, err := c.GlobalProjects.EnsureChild(ctx, "gpj_1", EnsureGlobalProjectChildParams{Type: "cell", RegionID: "eu1"})
	if err != nil || child.Data.ProjectID != "prj_9" || !child.Data.Created {
		t.Fatalf("child %+v, %v", child, err)
	}

	bill, err := c.GlobalProjects.Billing(ctx, "gpj_1")
	if err != nil || bill.Data.CapMicroUSD != nil || bill.Data.ForecastMicroUSD != 7300000 || len(bill.Data.Daily) != 1 {
		t.Fatalf("billing %+v, %v", bill, err)
	}

	_, err = c.GlobalProjects.Delete(ctx, "gpj_1")
	if !IsAPIErrorCode(err, "GLOBAL_PROJECT_NOT_EMPTY") {
		t.Fatalf("err %v", err)
	}
}

func TestGlobalProjectPathEscapingAndIDs(t *testing.T) {
	fake, c := newFakeManagedAPI(t, func(r recordedRequest) (int, string) {
		return 200, `{"ok":true,"data":{},"meta":{"requestId":"r","timestamp":"t"}}`
	})
	if _, err := c.GlobalProjects.Get(context.Background(), "gpj_a/b"); err != nil {
		t.Fatal(err)
	}
	if got := fake.all()[0].Path; got != "/api/v1/global-projects/gpj_a%2Fb" {
		t.Errorf("raw path %q", got)
	}
	if !IsGlobalProjectID("gpj_1") || IsGlobalProjectID("prj_1") {
		t.Error("IsGlobalProjectID")
	}
}
