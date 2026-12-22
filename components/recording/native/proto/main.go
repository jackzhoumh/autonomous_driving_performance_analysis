//go:build js && wasm

// Package main provides an in-memory protoc front end for the analysis Worker.
package main

import (
	"context"
	"fmt"
	"path"
	"strings"
	"syscall/js"

	"github.com/bufbuild/protocompile"
	"github.com/bufbuild/protocompile/parser"
	"github.com/bufbuild/protocompile/reporter"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
)

func parse(name, text string) (*descriptorpb.FileDescriptorProto, error) {
	handler := reporter.NewHandler(nil)
	tree, err := parser.Parse(name, strings.NewReader(text), handler)
	if err != nil {
		return nil, err
	}
	result, err := parser.ResultFromAST(tree, true, handler)
	if err != nil {
		return nil, err
	}
	return result.FileDescriptorProto(), nil
}

func binary(message proto.Message) any {
	data, err := proto.MarshalOptions{Deterministic: true}.Marshal(message)
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	result := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(result, data)
	return result
}

func compile(_ js.Value, args []js.Value) any {
	files, entry := args[0], args[1].String()
	resolver := protocompile.ResolverFunc(func(name string) (protocompile.SearchResult, error) {
		text := files.Call("get", name)
		if text.IsUndefined() {
			return protocompile.SearchResult{}, fmt.Errorf("missing project import %q", name)
		}
		fd, err := parse(name, text.String())
		if err != nil {
			return protocompile.SearchResult{}, err
		}
		for i, dependency := range fd.Dependency {
			relative := path.Join(path.Dir(name), dependency)
			if !files.Call("has", dependency).Bool() && files.Call("has", relative).Bool() {
				fd.Dependency[i] = relative
			}
		}
		return protocompile.SearchResult{Proto: fd}, nil
	})
	compiler := protocompile.Compiler{Resolver: protocompile.WithStandardImports(resolver), MaxParallelism: 1}
	linked, err := compiler.Compile(context.Background(), entry)
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	seen := make(map[string]bool)
	set := &descriptorpb.FileDescriptorSet{}
	var visit func(protoreflect.FileDescriptor)
	visit = func(fd protoreflect.FileDescriptor) {
		if seen[fd.Path()] {
			return
		}
		seen[fd.Path()] = true
		for i := 0; i < fd.Imports().Len(); i++ {
			visit(fd.Imports().Get(i).FileDescriptor)
		}
		set.File = append(set.File, protodesc.ToFileDescriptorProto(fd))
	}
	visit(linked[0])
	return binary(set)
}

func main() {
	js.Global().Set("adpaProjectProto", map[string]any{
		"compile": js.FuncOf(compile),
		"parse": js.FuncOf(func(_ js.Value, args []js.Value) any {
			file, err := parse(args[0].String(), args[1].String())
			if err != nil {
				return map[string]any{"error": err.Error()}
			}
			return binary(file)
		}),
	})
	select {}
}
