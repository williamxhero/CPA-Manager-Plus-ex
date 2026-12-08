package setting

import (
	"context"
	"database/sql"
	"path/filepath"
	"testing"

	_ "modernc.org/sqlite"
)

func TestListPageSizesRoundTrip(t *testing.T) {
	db, err := sql.Open("sqlite", filepath.Join(t.TempDir(), "list-page-size.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	if _, err = db.Exec("create table settings(key text primary key,value text not null,updated_at_ms integer not null)"); err != nil {
		t.Fatal(err)
	}

	missing, err := LoadListPageSizes(context.Background(), db)
	if err != nil {
		t.Fatal(err)
	}
	if len(missing.Sizes) != 0 {
		t.Fatalf("default = %+v", missing)
	}

	next := ListPageSizes{Sizes: map[string]int{
		"monitoring.realtime": 50,
		"accounts":            20,
		"bad id":              10,
		"aiProviders":         0,
		"codexInspection.results": 9999,
	}}
	if err = SaveListPageSizes(context.Background(), db, next); err != nil {
		t.Fatal(err)
	}
	got, present, err := FindListPageSizes(context.Background(), db)
	if err != nil || !present {
		t.Fatalf("present=%v err=%v", present, err)
	}
	if got.Sizes["monitoring.realtime"] != 50 || got.Sizes["accounts"] != 20 || len(got.Sizes) != 2 {
		t.Fatalf("saved = %+v", got)
	}
}
