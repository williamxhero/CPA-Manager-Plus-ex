package store

import (
	"context"

	"github.com/seakee/cpa-manager-plus/apps/manager-server/internal/repository/setting"
)

func (s *Store) LoadListPageSizes(ctx context.Context) (setting.ListPageSizes, error) {
	return setting.LoadListPageSizes(ctx, s.db)
}

func (s *Store) FindListPageSizes(ctx context.Context) (setting.ListPageSizes, bool, error) {
	return setting.FindListPageSizes(ctx, s.db)
}

func (s *Store) SaveListPageSizes(ctx context.Context, sizes setting.ListPageSizes) error {
	return setting.SaveListPageSizes(ctx, s.db, sizes)
}
