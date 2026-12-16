# Argument parser

Implement `parseArgs(argv, spec)` and `help(spec)` in `src/args.js`, and `ArgError` in
`src/errors.js`. `argv` is an array of strings (no program name). Put shared helpers where you like.

`spec` looks like:

```js
{
  options: {
    name:    { type: "string", alias: "n", required: true, description: "Who to greet" },
    count:   { type: "number", default: 1, description: "How many times" },
    verbose: { type: "boolean", alias: "v", description: "Say more" }
  },
  commands: { build: { options: { watch: { type: "boolean", alias: "w" } } } }  // optional
}
```

1. **Long options:** `--name value` and `--name=value`. A boolean is `--verbose` (true) or
   `--no-verbose` (false); `--verbose=false` is also false.
2. **Short options:** `-n value` uses the alias. Booleans can be grouped: `-vw` sets both. In a
   group, only the last letter may take a value (`-vn Ann`).
3. **Positionals** go to `_` in order. `--` ends option parsing: everything after it is
   positional, even if it starts with `-`.
4. **Types:** `number` values are parsed with `Number`; a non-numeric value throws
   `ArgError` with code `"TYPE"`. Unset options get their `default` (if any). Option names in the
   result use the spec's names, never aliases.
5. **Required:** a missing required option throws `ArgError` code `"MISSING"`, after all of argv is
   read.
6. **Unknown options** throw `ArgError` code `"UNKNOWN"`. When a known option name is within edit
   distance 2, the message ends with `Did you mean --<name>?`.
7. **Subcommands:** when `spec.commands` exists, the first positional that names a command selects
   it. Options after it are parsed with the command's options merged over the top-level ones. The
   result has `command` (its name, or `null`).
8. **Help:** `help(spec)` returns one line per option, sorted by name:
   `  -n, --name <string>   Who to greet (required)`. Options without an alias start with four
   spaces instead of `-n, `. Booleans have no `<type>`. Descriptions start in the same column for
   every line (two spaces after the longest left part). Then `(required)` or `(default: 1)` when
   they apply.

`ArgError` extends `Error` and has `code` and `option` (the option's spec name, or what was typed
for UNKNOWN).

The result of `parseArgs` is `{ options, _, command }`.
