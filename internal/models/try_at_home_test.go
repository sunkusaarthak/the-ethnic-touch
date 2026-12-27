package models

import "testing"

func TestTryAtHomeLimitsUseDistinctCartLines(t *testing.T) {
	line := TryAtHomeLine{ProductID: "purchased", Size: "M"}
	secondLine := TryAtHomeLine{ProductID: "purchased", Size: "L"}
	pick := func(line TryAtHomeLine, product, colour, size string) TryAtHomeSelection {
		return TryAtHomeSelection{MainLine: line, Variant: TryAtHomeVariant{ProductID: product, Colour: colour, Size: size}}
	}
	a := pick(line, "one", "Sand", "M")
	b := pick(line, "two", "Pink", "S")
	c := pick(secondLine, "three", "Ivory", "L")
	d := pick(secondLine, "four", "Pink", "M")
	tests := []struct {
		name      string
		lines     []TryAtHomeLine
		items     []TryAtHomeSelection
		wantError bool
	}{
		{"optional", nil, nil, false},
		{"two items on one line", []TryAtHomeLine{line}, []TryAtHomeSelection{a, b}, false},
		{"repeated lines do not add capacity", []TryAtHomeLine{line, line}, []TryAtHomeSelection{a, b, pick(line, "three", "Ivory", "S")}, true},
		{"four with two distinct sizes", []TryAtHomeLine{line, secondLine}, []TryAtHomeSelection{a, b, c, d}, false},
		{"fifth selection", []TryAtHomeLine{line, secondLine, {ProductID: "another"}}, []TryAtHomeSelection{a, b, c, d, pick(TryAtHomeLine{ProductID: "another"}, "five", "Blue", "XL")}, true},
		{"same variant repeated across lines", []TryAtHomeLine{line, secondLine}, []TryAtHomeSelection{a, pick(secondLine, "one", " sand ", "m")}, true},
		{"same product with another size", []TryAtHomeLine{line}, []TryAtHomeSelection{a, pick(line, "one", "Sand", "L")}, false},
		{"purchase line missing", []TryAtHomeLine{line}, []TryAtHomeSelection{c}, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := ValidateTryAtHomeSelections(tc.lines, tc.items)
			if (err != nil) != tc.wantError {
				t.Fatalf("validation = %v, want error %t", err, tc.wantError)
			}
		})
	}
}
