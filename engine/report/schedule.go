// Package report reconciles the daily drafts an authenticated report worker owes.
package report

import (
	"context"
	"fmt"
	"time"
	_ "time/tzdata" // A report worker also runs in minimal containers.
)

const dayLayout = "2006-01-02"

// Drafts represents the drafts and schedule of one authenticated author.
type Drafts interface {
	// LastCompleted returns an empty string on the first run.
	LastCompleted(context.Context) (string, error)
	// Ensure must durably create or find the same draft for repeated calls on a day.
	Ensure(ctx context.Context, day string) error
	// RecordCompleted advances the persisted schedule after Ensure succeeds.
	RecordCompleted(ctx context.Context, day string) error
}

// Reconcile creates today's draft and any missed drafts since the worker's first
// successful run. Dates follow Europe/Moscow, as in the document sidebar.
func Reconcile(ctx context.Context, drafts Drafts, now time.Time) error {
	zone, err := time.LoadLocation("Europe/Moscow")
	if err != nil {
		return fmt.Errorf("load report timezone: %w", err)
	}
	last, err := drafts.LastCompleted(ctx)
	if err != nil {
		return fmt.Errorf("read report schedule: %w", err)
	}
	local := now.In(zone)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, zone)
	next := today
	if last != "" {
		completed, err := time.ParseInLocation(dayLayout, last, zone)
		if err != nil {
			return fmt.Errorf("invalid completed report date: %w", err)
		}
		next = completed.AddDate(0, 0, 1)
	}
	for ; !next.After(today); next = next.AddDate(0, 0, 1) {
		if err := ctx.Err(); err != nil {
			return err
		}
		day := next.Format(dayLayout)
		if err := drafts.Ensure(ctx, day); err != nil {
			return fmt.Errorf("ensure report for %s: %w", day, err)
		}
		if err := drafts.RecordCompleted(ctx, day); err != nil {
			return fmt.Errorf("save report schedule for %s: %w", day, err)
		}
	}
	return nil
}
