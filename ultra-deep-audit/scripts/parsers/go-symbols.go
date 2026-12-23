// Reads a batch of source strings from stdin. Never loads packages or opens the audited tree.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
)

type symbol struct {
	Name  string `json:"symbol"`
	Start int    `json:"line"`
	End   int    `json:"end_line"`
}

func symbols(src string) []symbol {
	set := token.NewFileSet()
	tree, err := parser.ParseFile(set, "input.go", src, parser.SkipObjectResolution)
	if err != nil {
		return nil
	}
	found := []symbol{}
	ast.Inspect(tree, func(node ast.Node) bool {
		var name string
		switch f := node.(type) {
		case *ast.FuncDecl:
			if f.Body == nil {
				return false
			}
			name = f.Name.Name
		case *ast.FuncLit:
			name = "anonymous"
		default:
			return true
		}
		found = append(found, symbol{name, set.PositionFor(node.Pos(), false).Line, set.PositionFor(node.End(), false).Line})
		return true
	})
	return found
}
func main() {
	var sources []string
	if json.NewDecoder(os.Stdin).Decode(&sources) != nil {
		os.Exit(1)
	}
	out := make([][]symbol, len(sources))
	for i, src := range sources {
		out[i] = symbols(src)
	}
	if json.NewEncoder(os.Stdout).Encode(out) != nil {
		os.Exit(1)
	}
}
