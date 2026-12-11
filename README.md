# slopviz

Navigate a Rust workspace by zooming: crates, then modules, then
functions and types, then code. The command is `viz`.

```text
rust-analyzer ──► extract ──► graph ──► viz serve ──► browser
                                           ▲
            viz focus / touch / diff / tour ┘   (you, or a coding agent)
```

A prototype. It runs on your machine and serves on `127.0.0.1:7878`.

## Run

Requires Rust, `rust-analyzer` and `git` on the path.

```sh
cargo build
target/debug/viz serve /path/to/workspace
```

Open <http://127.0.0.1:7878>. The first start indexes the workspace
with `rust-analyzer scip`, which takes a while on a large one. Pass
`--index index.scip` to reuse an index.

The viewer's files are read from `web/` in this repository, so run the
binary from a checkout. There is no build step for them.

## Look around

| Input | Does |
| --- | --- |
| scroll, drag | zoom and pan; nodes open as they grow |
| click | select a node, in the diagram or the sidebar |
| cmd/ctrl-click in code | jump to a definition |
| `d` | explain the selected function or type in words |
| `s` | show functions as summaries, not code |
| `[` `]` | step through a review's changes or a tour's stops |
| space | play a tour |
| `t` | switch between the clean and the neon look |

Edges from the selected node show what it calls; edges into it show
what calls it.

## Drive it from a terminal

Each command talks to the running server.

```sh
viz focus extract::graph --say "The graph lives here."
viz touch crates/extract/src/git.rs --lines 80-95
viz diff main          # mark what changed since main; no argument clears
viz tour tour.json     # play a tour; no argument ends it
```

`viz serve --diff main` starts in review.

A tour is a JSON file of ordered stops with captions:

```json
{
  "title": "Add retries",
  "base": "main",
  "steps": [
    { "id": "swim::node", "say": "Retries live here." },
    { "file": "swim/src/node.rs", "lines": { "start": 10, "end": 20 },
      "say": "The new loop." }
  ]
}
```

## Follow a coding agent

`viz hook` reads a Claude Code `PostToolUse` payload on stdin and
reports the edit, so the viewer flies to what the agent just changed.
It never fails, so a stopped server does not block the agent.

```json
{
  "hooks": {
    "PostToolUse": [
      { "matcher": "Edit|Write",
        "hooks": [{ "type": "command", "command": "viz hook" }] }
    ]
  }
}
```

## Descriptions in words

`d` and `s` ask a language model what a function does. This sends that
function's source to the model's endpoint.

- The key is read from `ENMAAS_KEY`. Without it, `d` and `s` report an
  error and the rest works.
- `--describe-url` and `--describe-model` choose the endpoint and the
  model. A model whose name does not start with `rits/` is refused.
- `d` asks about the selected node only. `s` asks about every function
  in view, three at a time.
- Answers are kept in memory until the server stops.

## Layout

```text
crates/extract   workspace ──► graph: SCIP index, syntax, git diff
crates/server    the viz binary: HTTP server, event channel, model client
web              the viewer: plain ES modules, libraries vendored
```

## Limits

- Rust only. Changes in other files do not appear in a review.
- Closures, macros and async blocks are not nodes.
- A step of a description can point a line or two off.
- A server restart loses the page's state and the cached descriptions.
