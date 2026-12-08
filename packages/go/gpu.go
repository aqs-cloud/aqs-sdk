package aqs

import (
	"context"
	"fmt"
	"net/url"
)

type GpuService struct {
	client *Client
}

// List lists a project's GPU instances (the instances of
// GET /api/v1/projects/:projectId/gpu). GPU is not offered on AQS Cloud.
func (s *GpuService) List(ctx context.Context, projectID string) (*Response[[]GpuInstance], error) {
	path := fmt.Sprintf("/api/v1/projects/%s/gpu", url.PathEscape(projectID))
	res, err := Request[struct {
		Instances []GpuInstance `json:"instances"`
	}](ctx, s.client, "GET", path, nil)
	if err != nil {
		return nil, err
	}
	instances := res.Data.Instances
	if instances == nil {
		instances = []GpuInstance{}
	}
	return &Response[[]GpuInstance]{OK: res.OK, Data: instances, Meta: res.Meta}, nil
}
