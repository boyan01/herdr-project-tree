// Package store opens the SQLite files agents keep (codex, agy, opencode), read-only.
package store

import (
	"database/sql"
	"net/url"

	_ "github.com/ncruces/go-sqlite3/driver"
)

func OpenReadOnly(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite3", (&url.URL{Scheme: "file", Path: path}).String()+"?mode=ro&_timefmt=sqlite")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(2)
	return db, nil
}
