package aqs

import (
	"context"
	"fmt"
	"net/url"
)

type OrganizationsService struct {
	client *Client
}

func (s *OrganizationsService) List(ctx context.Context) (*Response[[]Organization], error) {
	return Request[[]Organization](ctx, s.client, "GET", "/api/v1/organizations", nil)
}

// Get returns one of your organizations. The API has no single-organization
// route; this filters List and returns a 404 *APIError when it is not yours.
func (s *OrganizationsService) Get(ctx context.Context, orgID string) (*Response[Organization], error) {
	res, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, org := range res.Data {
		if org.ID == orgID {
			return &Response[Organization]{OK: res.OK, Data: org, Meta: res.Meta}, nil
		}
	}
	return nil, &APIError{StatusCode: 404, Message: fmt.Sprintf("organization %s not found", orgID)}
}

func (s *OrganizationsService) Create(ctx context.Context, name string) (*Response[Organization], error) {
	return Request[Organization](ctx, s.client, "POST", "/api/v1/organizations/create", map[string]string{
		"name": name,
	})
}

// ListMembers lists an organization's members (the members of
// GET /api/v1/organizations/:organizationId/team).
func (s *OrganizationsService) ListMembers(ctx context.Context, orgID string) (*Response[[]OrgMember], error) {
	path := fmt.Sprintf("/api/v1/organizations/%s/team", url.PathEscape(orgID))
	res, err := Request[struct {
		Members []OrgMember `json:"members"`
	}](ctx, s.client, "GET", path, nil)
	if err != nil {
		return nil, err
	}
	members := res.Data.Members
	if members == nil {
		members = []OrgMember{}
	}
	for i := range members {
		members[i].ID = members[i].UserID
	}
	return &Response[[]OrgMember]{OK: res.OK, Data: members, Meta: res.Meta}, nil
}
