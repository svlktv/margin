package report

import (
	"context"
	"errors"
	"reflect"
	"testing"
	"time"
)

type draftStore struct {
	completed string
	created   []string
	failSave  bool
}

func (s *draftStore) LastCompleted(_ context.Context) (string, error) {
	return s.completed, nil
}

func (s *draftStore) Ensure(_ context.Context, day string) error {
	for _, existing := range s.created {
		if existing == day {
			return nil
		}
	}
	s.created = append(s.created, day)
	return nil
}

func (s *draftStore) RecordCompleted(_ context.Context, day string) error {
	if s.failSave {
		return errors.New("test write failure")
	}
	s.completed = day
	return nil
}

func TestFirstRunAndMoscowMidnight(t *testing.T) {
	drafts := &draftStore{}
	reconcile := func(hour, minute int) {
		t.Helper()
		if err := Reconcile(context.Background(), drafts, time.Date(2026, 12, 21, hour, minute, 0, 0, time.UTC)); err != nil {
			t.Fatal(err)
		}
	}
	reconcile(20, 59)
	reconcile(21, 0)
	reconcile(21, 1)
	want := []string{"2026-12-21", "2026-12-22"}
	if !reflect.DeepEqual(drafts.created, want) {
		t.Fatalf("drafts = %v; want %v", drafts.created, want)
	}
}

func TestRestartFillsMissedDatesAndCanRetryAfterSavingTheDraft(t *testing.T) {
	ctx := context.Background()
	store := &draftStore{completed: "2026-12-30", failSave: true}
	when := time.Date(2027, 1, 2, 1, 12, 0, 0, time.UTC)
	if err := Reconcile(ctx, store, when); err == nil {
		t.Fatal("expected the schedule save to fail")
	}
	if !reflect.DeepEqual(store.created, []string{"2026-12-31"}) || store.completed != "2026-12-30" {
		t.Fatalf("partial run = %#v", store)
	}
	store.failSave = false
	if err := Reconcile(ctx, store, when); err != nil {
		t.Fatal(err)
	}
	want := []string{"2026-12-31", "2027-01-01", "2027-01-02"}
	if !reflect.DeepEqual(store.created, want) || store.completed != "2027-01-02" {
		t.Fatalf("restarted run = %#v; want %v", store, want)
	}
}
