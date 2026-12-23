package textsync

import (
	"bytes"
	"reflect"
	"testing"
)

func seedText(t *testing.T, text string) []byte {
	t.Helper()
	state, err := Seed(Paragraph{Text: text})
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func edit(t *testing.T, base []byte, replica uint32, paragraph Paragraph) []byte {
	t.Helper()
	state, err := Edit(base, replica, paragraph)
	if err != nil {
		t.Fatal(err)
	}
	return state
}

func merged(t *testing.T, states ...[]byte) Paragraph {
	t.Helper()
	state, err := Merge(states...)
	if err != nil {
		t.Fatal(err)
	}
	paragraph, err := Read(state)
	if err != nil {
		t.Fatal(err)
	}
	return paragraph
}

func TestConcurrentPrefixAndSuffix(t *testing.T) {
	base := seedText(t, "Draft outline")
	first := edit(t, base, 101, Paragraph{Text: "Review: Draft outline"})
	second := edit(t, base, 102, Paragraph{Text: "Draft outline due Friday"})
	for _, states := range [][][]byte{{first, second}, {second, first}, {second, first, second}} {
		got := merged(t, states...)
		if got.Text != "Review: Draft outline due Friday" {
			t.Fatalf("concurrent changes produced %q", got.Text)
		}
	}
}

func TestConcurrentInsertAtSamePosition(t *testing.T) {
	base := seedText(t, "Delivery dates")
	first := edit(t, base, 101, Paragraph{Text: "Delivery dates [reviewed]"})
	second := edit(t, base, 102, Paragraph{Text: "Delivery dates [approved]"})
	got := merged(t, first, second).Text
	reversed := merged(t, second, first).Text
	if got != reversed || (got != "Delivery dates [reviewed] [approved]" && got != "Delivery dates [approved] [reviewed]") {
		t.Fatalf("opposite delivery orders produced %q and %q", got, reversed)
	}
}

func TestOfflineDeletionSurvivesAnotherDevicesEdits(t *testing.T) {
	base := seedText(t, "Draft: delivery on Friday")
	first := edit(t, base, 101, Paragraph{Text: "delivery on Friday"})
	first = edit(t, first, 101, Paragraph{Text: "delivery on Friday at noon"})
	second := edit(t, base, 102, Paragraph{Text: "Draft: delivery on Monday"})
	if got := merged(t, second, first, base).Text; got != "delivery on Monday at noon" {
		t.Fatalf("reconnected edits produced %q", got)
	}
}

func TestFormattingFollowsTextWithUTF16Offsets(t *testing.T) {
	base := seedText(t, "🚀 проект")
	first := edit(t, base, 101, Paragraph{Text: "План: 🚀 проект"})
	second := edit(t, base, 102, Paragraph{
		Text:  "🚀 проект",
		Marks: []Mark{{Start: 3, End: 9, Kind: "link", Value: "margin://project"}},
	})
	got := merged(t, first, second)
	want := Paragraph{Text: "План: 🚀 проект", Marks: []Mark{{Start: 9, End: 15, Kind: "link", Value: "margin://project"}}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("merged formatting = %#v; want %#v", got, want)
	}
}

func TestSeedIsIndependentOfMarkOrder(t *testing.T) {
	paragraph := Paragraph{Text: "report", Marks: []Mark{
		{Start: 0, End: 6, Kind: "bold"}, {Start: 1, End: 4, Kind: "italic"},
	}}
	first, err := Seed(paragraph)
	if err != nil {
		t.Fatal(err)
	}
	paragraph.Marks[0], paragraph.Marks[1] = paragraph.Marks[1], paragraph.Marks[0]
	second, err := Seed(paragraph)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(first, second) {
		t.Fatal("same starting paragraph received different seeds")
	}
}

func TestInvalidMarkCannotSplitSurrogatePair(t *testing.T) {
	_, err := Seed(Paragraph{Text: "🚀", Marks: []Mark{{Start: 1, End: 2, Kind: "bold"}}})
	if err == nil {
		t.Fatal("accepted a mark beginning inside a surrogate pair")
	}
}
