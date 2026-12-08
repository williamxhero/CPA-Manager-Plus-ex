package setting

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"time"
)

const listPageSizeKey = "list_page_size_v1"

var safeListPageSizeID = regexp.MustCompile(`^[a-zA-Z0-9._-]{1,64}$`)

type ListPageSizes struct {
	Sizes map[string]int `json:"sizes"`
}

func DefaultListPageSizes() ListPageSizes {
	return ListPageSizes{Sizes: map[string]int{}}
}

func LoadListPageSizes(ctx context.Context, db *sql.DB) (ListPageSizes, error) {
	sizes, _, err := FindListPageSizes(ctx, db)
	return sizes, err
}

func FindListPageSizes(ctx context.Context, db *sql.DB) (ListPageSizes, bool, error) {
	var raw string
	err := db.QueryRowContext(ctx, "select value from settings where key = ?", listPageSizeKey).Scan(&raw)
	if errors.Is(err, sql.ErrNoRows) {
		return DefaultListPageSizes(), false, nil
	}
	if err != nil {
		return ListPageSizes{}, false, err
	}
	sizes := DefaultListPageSizes()
	if err := json.Unmarshal([]byte(raw), &sizes); err != nil {
		return ListPageSizes{}, false, err
	}
	return normalizeListPageSizes(sizes), true, nil
}

func SaveListPageSizes(ctx context.Context, db *sql.DB, sizes ListPageSizes) error {
	sizes = normalizeListPageSizes(sizes)
	raw, err := json.Marshal(sizes)
	if err != nil {
		return err
	}
	_, err = db.ExecContext(
		ctx,
		"insert into settings(key,value,updated_at_ms) values(?,?,?) on conflict(key) do update set value=excluded.value,updated_at_ms=excluded.updated_at_ms",
		listPageSizeKey,
		string(raw),
		time.Now().UnixMilli(),
	)
	return err
}

func normalizeListPageSizes(sizes ListPageSizes) ListPageSizes {
	next := DefaultListPageSizes()
	if sizes.Sizes == nil {
		return next
	}
	ids := make([]string, 0, len(sizes.Sizes))
	for id := range sizes.Sizes {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if !safeListPageSizeID.MatchString(id) {
			continue
		}
		value := sizes.Sizes[id]
		if value < 1 || value > 1000 {
			continue
		}
		next.Sizes[id] = value
		if len(next.Sizes) == 100 {
			break
		}
	}
	return next
}
