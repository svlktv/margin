// Package textsync converts paragraph edits into replicated text and formatting operations.
package textsync

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"unicode/utf8"

	"github.com/reearth/ygo/crdt"
	"github.com/sergi/go-diff/diffmatchpatch"
)

const (
	paragraphKey = "paragraph"
	seedReplica  = 1
)

// Mark covers the half-open UTF-16 range [Start, End). Marks of different kinds may overlap.
type Mark struct {
	Start int
	End   int
	Kind  string
	Value string
}

type Paragraph struct {
	Text  string
	Marks []Mark
}

// Seed converts an existing paragraph into the common ancestor for every replica.
// Callers must seed a given paragraph from the same authoritative revision.
func Seed(initial Paragraph) ([]byte, error) {
	return write(crdt.New(crdt.WithClientID(seedReplica)), initial)
}

// Edit applies a change to the revision the editor displayed when the edit began.
// Each device uses its own stable replica ID. Writes on a replica must build on
// its previously saved state, including when another device is offline.
func Edit(base []byte, replica uint32, next Paragraph) ([]byte, error) {
	if replica <= seedReplica {
		return nil, errors.New("paragraph replica ID is reserved")
	}
	doc := crdt.New(crdt.WithClientID(crdt.ClientID(replica)))
	if err := crdt.ApplyUpdateV1(doc, base, nil); err != nil {
		return nil, fmt.Errorf("load paragraph revision: %w", err)
	}
	return write(doc, next)
}

// Merge combines full paragraph revisions. It also accepts repeated revisions.
func Merge(revisions ...[]byte) ([]byte, error) {
	return crdt.MergeUpdatesV1(revisions...)
}

func Read(revision []byte) (Paragraph, error) {
	doc := crdt.New()
	if err := crdt.ApplyUpdateV1(doc, revision, nil); err != nil {
		return Paragraph{}, fmt.Errorf("load paragraph revision: %w", err)
	}
	return readText(doc.GetText(paragraphKey))
}

func write(doc *crdt.Doc, next Paragraph) ([]byte, error) {
	marks, err := canonicalMarks(next)
	if err != nil {
		return nil, err
	}
	text := doc.GetText(paragraphKey)
	before, err := readText(text)
	if err != nil {
		return nil, err
	}
	diff := diffmatchpatch.New().DiffMain(before.Text, next.Text, false)
	doc.Transact(func(tx *crdt.Transaction) {
		position := 0
		for _, part := range diff {
			units := utf16Length(part.Text)
			switch part.Type {
			case diffmatchpatch.DiffDelete:
				text.Delete(tx, position, units)
			case diffmatchpatch.DiffInsert:
				text.Insert(tx, position, part.Text, nil)
				position += units
			case diffmatchpatch.DiffEqual:
				position += units
			}
		}
	})
	// An insertion can inherit formatting from its neighbours. Compare the
	// formatting on the edited text before emitting any explicit mark changes.
	after, err := readText(text)
	if err != nil {
		return nil, err
	}
	changes := markChanges(after.Marks, marks)
	if len(changes) > 0 {
		doc.Transact(func(tx *crdt.Transaction) {
			for _, change := range changes {
				text.Format(tx, change.start, change.end-change.start, crdt.Attributes{change.kind: change.value})
			}
		})
	}
	return crdt.EncodeStateAsUpdateV1(doc, nil), nil
}

func readText(text *crdt.YText) (Paragraph, error) {
	var marks []Mark
	position := 0
	for _, part := range text.ToDelta() {
		value, ok := part.Insert.(string)
		if !ok {
			return Paragraph{}, errors.New("paragraph revision contains a non-text item")
		}
		end := position + utf16Length(value)
		for kind, data := range part.Attributes {
			value, ok := data.(string)
			if !ok {
				return Paragraph{}, fmt.Errorf("paragraph mark %q has a non-string value", kind)
			}
			marks = append(marks, Mark{Start: position, End: end, Kind: kind, Value: value})
		}
		position = end
	}
	paragraph := Paragraph{Text: text.ToString(), Marks: marks}
	var err error
	paragraph.Marks, err = canonicalMarks(paragraph)
	return paragraph, err
}

func utf16Length(text string) int {
	length := 0
	for _, char := range text {
		length++
		if char > 0xFFFF {
			length++
		}
	}
	return length
}

func canonicalMarks(paragraph Paragraph) ([]Mark, error) {
	if !utf8.ValidString(paragraph.Text) {
		return nil, errors.New("paragraph text is not UTF-8")
	}
	boundaries := map[int]bool{0: true}
	position := 0
	for _, char := range paragraph.Text {
		position++
		if char > 0xFFFF {
			position++
		}
		boundaries[position] = true
	}
	marks := slices.Clone(paragraph.Marks)
	slices.SortFunc(marks, func(a, b Mark) int {
		if order := cmp.Compare(a.Kind, b.Kind); order != 0 {
			return order
		}
		return cmp.Compare(a.Start, b.Start)
	})
	result := marks[:0]
	for _, mark := range marks {
		if mark.Kind == "" || !utf8.ValidString(mark.Kind) || !utf8.ValidString(mark.Value) ||
			mark.Start >= mark.End || !boundaries[mark.Start] || !boundaries[mark.End] {
			return nil, fmt.Errorf("invalid paragraph mark at %d:%d", mark.Start, mark.End)
		}
		if count := len(result); count > 0 && result[count-1].Kind == mark.Kind {
			previous := &result[count-1]
			if mark.Start < previous.End {
				return nil, fmt.Errorf("overlapping paragraph marks of kind %q", mark.Kind)
			}
			if mark.Start == previous.End && mark.Value == previous.Value {
				previous.End = mark.End
				continue
			}
		}
		result = append(result, mark)
	}
	return result, nil
}

type markChange struct {
	start, end int
	kind       string
	value      any // nil clears an attribute; even the empty string is a valid mark value.
}

type markTransition struct {
	position int
	value    any
}

func markTransitions(marks []Mark) map[string][]markTransition {
	result := make(map[string][]markTransition)
	for _, mark := range marks {
		transitions := result[mark.Kind]
		if len(transitions) > 0 && transitions[len(transitions)-1].position == mark.Start {
			transitions = transitions[:len(transitions)-1]
		}
		result[mark.Kind] = append(transitions, markTransition{mark.Start, mark.Value}, markTransition{mark.End, nil})
	}
	return result
}

func markChanges(before, after []Mark) []markChange {
	left, right := markTransitions(before), markTransitions(after)
	kinds := make([]string, 0, len(left)+len(right))
	for kind := range left {
		kinds = append(kinds, kind)
	}
	for kind := range right {
		if _, present := left[kind]; !present {
			kinds = append(kinds, kind)
		}
	}
	slices.Sort(kinds)
	var changes []markChange
	for _, kind := range kinds {
		previous, next := left[kind], right[kind]
		var previousValue, nextValue any
		for position := 0; len(previous)+len(next) > 0; {
			end := 0
			switch {
			case len(previous) == 0:
				end = next[0].position
			case len(next) == 0:
				end = previous[0].position
			default:
				end = min(previous[0].position, next[0].position)
			}
			if end > position && previousValue != nextValue {
				changes = append(changes, markChange{position, end, kind, nextValue})
			}
			if len(previous) > 0 && previous[0].position == end {
				previousValue, previous = previous[0].value, previous[1:]
			}
			if len(next) > 0 && next[0].position == end {
				nextValue, next = next[0].value, next[1:]
			}
			position = end
		}
	}
	return changes
}
