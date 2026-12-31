# thulu-browser

MCP server that exposes Chromium (through Playwright) as a tool agents can use.

## Exposed tools

38 tools, declared in `server.js` (the `browser_*` ones and the two without a session), `evidence/tools.js` (the `evidence_*` ones) and `drive/tools.js` (`browser_drive`). The catalog for the picker is in `tool.yaml`.

| Group | Tools | What they do |
|------|-------|-----------|
| No session | `screenshot`, `get_text` | PNG or `innerText` of a URL, each in a fresh Chromium context |
| Session | `browser_new_session`, `browser_close_session` | Opens an isolated `BrowserContext` and returns `session_id` (with `record_video=true` it records a `.webm`); closing it frees resources |
| Navigation and reading | `browser_navigate`, `browser_get_state`, `browser_get_text`, `browser_screenshot` | Go to a URL, list interactive elements with an index, visible text and a capture of the current page |
| Interaction | `browser_click`, `browser_type`, `browser_select`, `browser_scroll`, `browser_hover`, `browser_press_key` | By `get_state` index or CSS selector. `browser_type` with `secret` keeps the value out of the log, the response and the take; in a recording chat, `secret` without `text` asks Thulu for the value |
| Time | `browser_wait` | A pause of up to 10 000 ms |
| Scripts | `browser_run_script`, `browser_list_scripts` | Runs a Playwright script (by name, path or inline code) inside this Node process |
| Log | `browser_get_session_log`, `browser_export_script` | The session's JSON log and a reusable Playwright script generated from it |
| Evidence | `evidence_start`, `evidence_shot`, `evidence_verify`, `evidence_note`, `evidence_drop_step`, `evidence_finish`, `evidence_get_take`, `evidence_render`, `evidence_publish` | Filmed takes with cursor and captions, annotated captures, verdicts per test case, before/after and publishing to the task. `evidence_drop_step` strikes a detour out of the take |
| Shared flows | `evidence_flows`, `evidence_use_flow` | The project's flows that apply on the current page, and playing one inside a take as a single step that calls it by name |
| Executor | `browser_drive` | Hands the session to the run's executor (a decision model or another language model), which picks each click until the goal is done, it gets stuck or it reaches the step limit. Only for a tester with its own executor, or a recording chat created with one |
| Library replay | `evidence_replay` | Plays a library case into the take until a step or check fails or a page is reached, so the tester retouches only the failed step and resumes |
| Evidence library | `evidence_recording`, `evidence_save_case` | In a recording chat: which case to record and in which environment, and saving the take as the case's recording (it queues a first run). For a new case, `evidence_save_case(feature, wait)` waits for the agent-less replay and reports its HTTP writes |

The agent's usage manual is in `skill.md`.

### How captures and videos reach the task

With a task to upload them to, images do not pass through the model's context as base64. If the upload fails, the tool says so in the response and returns the image inline.

- `screenshot` and `browser_screenshot` with `task_id` (or a session opened with `task_id`): the server uploads the full-resolution PNG as a task attachment, through the daemon's API (`OCTOPUS_API`) and with the key of the run that opened the session. The response carries the attachment id and not the image.
- `evidence_shot` outside a take also uploads the annotated capture to the task.
- Video: `evidence_finish` builds a draft (MP4 and contact sheet) and `evidence_publish(render_id)` uploads the video, captures, chapters and take to the task, publishes the report in the Reports tab and records the test case runs. The `record_video` `.webm` does not reach the task.
- Without `task_id`, `screenshot` and `browser_screenshot` return the image inline for the agent to look at. It costs vision tokens and is not stored.

`instance_id` + `agent_type` are still accepted and write to `<AGENTS_ROOT>/<agent_type>/runs/<instance_id>/` (captures, and the `.webm` when the session closes). The `deploy/` stacks and the chart mount a scratch directory there that the daemon does not read, so that reaches no task.

### Evidence library runner

The same image runs the library's batches (`docs/evidence.md`, "Running a batch") with `node evidence/job.js` and three variables: `OCTOPUS_API`, `OCTOPUS_API_KEY` (the batch's key) and `EVIDENCE_BATCH_ID`. It asks for the next run (`POST /evidence/jobs/{batch}/next`), replays the take with `renderTake` against the environment's base URL and with its test logins, uploads video, take, chapters, poster and captures (`.../runs/{run}/artifacts`), sends the result (`.../result`) and asks again until it gets 204. It never allows steps with side effects: a take recorded with `changes_data` comes back as `error`. It retries 5xx answers and dropped connections; login values and the key appear in no log, report or error. Each run works in `/tmp` and deletes its files once they are uploaded.

## Build

```bash
docker build -t thulu-browser tools/thulu-browser/
```

## Run (manual, dev)

The usual way is `docker compose -f tools/docker-compose.yml up -d thulu-browser`. By hand, with the same hardening the `deploy/` stacks use:

```bash
docker run -d -p 127.0.0.1:3010:3000 \
  --network octopus-agents --network-alias thulu-browser \
  --user 1000:1000 --read-only --tmpfs /tmp --tmpfs /agents-shared \
  --cap-drop ALL --security-opt no-new-privileges --shm-size 1g \
  -e HOME=/tmp -e OCTOPUS_API=http://octopus:8585 \
  --name thulu-browser thulu-browser
```

Endpoints:
- `GET  /sse`: MCP transport (SSE). It asks for the run's key (`X-API-Key` or
  `Authorization: Bearer`); without a key, 401. `?catalog=1` without a key
  opens a session that only lists tools.
- `POST /messages?sessionId=...`: MCP messages. Each one has to carry the same
  key as its session's handshake; otherwise, 401.
- `GET  /health`: liveness check
- `GET  /live?session=<id>`: the live view of the key's own browser, as
  server-sent events (see "Live view" below). Same key as `/sse`; a
  catalog-only server answers 403.
- `POST /live/answer {pick, hint}`: the person answers the doubt the executor
  is waiting on; 409 when the tester answered first.
- `POST /live/hold`: the person paused; the executor makes no more clicks, not
  even one already decided.
- `POST /live/point {x, y}`: the control under that point of the page (page pixels),
  as `{element: {name, role, box}}` or `null`.

Variables:

| Variable | Default | Effect |
|---|---|---|
| `PORT` | `3000` | port |
| `LISTEN_HOST` | `0.0.0.0` | interface; the per-run mode uses `127.0.0.1` |
| `MCP_REQUIRED_KEY` | empty | if set, the only key that opens a session (catalog included). The daemon sets it on the per-run browser to that run's key |
| `MCP_ALLOWED_TOOLS` | empty | comma-separated list of tools: the most a session can see and call; `?tools=` only shrinks it. The daemon sets it on the per-run browser when the stage grants only some tools |
| `MCP_CATALOG_ONLY` | empty | `1`: it only opens the catalog session (`?catalog=1`) and runs no tool. For the shared server when each run has its own |
| `OCTOPUS_API` | none | the daemon's URL, to upload captures and evidence |
| `LIVE_MAX_VIEWERS` | `4` | live streams one key may hold open; one more answers 429 |
| `LIVE_MAX_FPS` | `4` | frames a second each viewer gets at most (the last frame of a burst always arrives) |
| `LIVE_JPEG_QUALITY` | `60` | JPEG quality of the live frames when no take is filming |
| `LIVE_MAX_WIDTH` | `1024` | width the live frames are scaled to (a filming take sends its full-size frames) |
| `LIVE_KEEPALIVE_MS` | `1200000` | while someone watches, a session stays open this long after the agent's last tool call |

## Live view

`GET /live` is what the dashboard's "New case" shows next to the chat: the
browser of the sessions the key opened, read-only, through the daemon
(`GET /chats/{id}/browser/live`, `docs/evidence.md`). It streams
`hello`, `session` (`waiting`, `attached`, `closed`), `snapshot` (the take
being filmed: steps and checks), `frame` (base64 JPEG), `viewport`, `nav`,
`activity` (each tool call: start, done, error), `take`, `step_start`, `step`,
`step_failed`, `step_dropped` and `check`, plus `: ping` every 15 s. While the agent tests the case
in a clean browser (`evidence_render`) it carries that run instead: `film`, `film_step` (with `at`,
the take step), `film_result` and `film_waiting`; a batch run sends the same to the daemon
(`evidence/live-push.js`).

While an executor clicks (`browser_drive`, `drive/`), the stream also carries
`drive` with a `state`: `started`, `asking`, `decided`, `acted`, `parts`,
`nudged`, `paused` (with `kind`, the candidates and what it needs), `resumed`
(with `by`: the person or the tester), `no_images` and `ended`. The executor is
whoever the run names (the recording's, or a tester's own): the browser sends
each question to the daemon (`POST /executor/decide`) and never knows the
model. The engine is split in `drive/core` (the loop, no Playwright) and
`drive/web` (the page), joined by the contract in `drive/surface.js`.

- A session belongs to the key that opened it: on a shared server another
  key gets "session not found" from every tool and sees nothing on `/live`.
- One screencast per page (`lib/screencast-hub.js`), shared by the take's
  camera and the viewers: with nobody watching and no take filming, none runs.
- Password fields, fields a secret was typed into (`data-thulu-secret`) and
  the take's `redact_css` are blurred (`lib/live-redact.js`). A secret the app
  echoes elsewhere on screen is visible.
- `lib/requests.js` counts the page's POST/PUT/PATCH/DELETE to the take's
  hosts (GraphQL: mutations only) by normalized path. `evidence_finish` lists
  them and the library runner sends them as the run's `writes`: they decide
  whether a case is proposed for production.

## Shared or per run

With `OCTOPUS_BROWSER_MODE=per-run` on the daemon (the default with
`OCTOPUS_SAAS_MODE=1`) each run that has thulu-browser on the stage gets its
own: a sidecar in the agent's pod (Kubernetes) or a container in the agent's
network namespace (Docker), on `127.0.0.1:3010` and with
`MCP_REQUIRED_KEY` = the run's key. The reason: `browser_run_script` runs the
agent's JavaScript inside this Node process, and in a shared server that
script can read the other sessions' keys. Details in
[`docs/mcp-integration.md`](../../docs/mcp-integration.md#per-run-thulu-browser).

## Trying it by hand

```bash
# Liveness
curl -s http://localhost:3000/health

# Listing tools and calling screenshot over MCP needs an MCP client.
# For a quick check, connect from an agent with its MCP config pointing at
# http://host.docker.internal:3000/sse  (macOS/Windows)  or
# http://172.17.0.1:3000/sse              (Linux with the default bridge)
```

## How an agent uses it

The dispatcher puts `thulu-browser` in `MCP_TOOLS` when the stage grants it to the agent type, and `images/snippets/mcp-config.sh` writes it into `/workspace/.mcp.json` with the URL of the daemon's proxy (`/mcp-proxy/thulu-browser`; in per-run mode, the loopback). The proxy adds the `X-API-Key` header with the run's key if the MCP registration has "Acts on Thulu for the agent" ticked; without a key the server answers 401. Claude Code discovers the server at startup and the tools are named `mcp__thulu-browser__<tool>`. Details of the wiring and of the `@` suffixes in [`docs/mcp-integration.md`](../../docs/mcp-integration.md).

## Notes

- **Context per session**: `screenshot` and `get_text` open a new `browserContext` per call. For login + action, use `browser_new_session` and the `session_id` it returns; an unused session closes after 10 minutes (`SESSION_IDLE_MS`).
- **Browser singleton**: the process boots Chromium once, on the first call. In shared mode, several agents in parallel share that browser and that Node process, each with its own context; the context isolates pages, not the JavaScript of `browser_run_script`. Hence the per-run mode.
- **Auth per session, not per network**: each session needs a run key and each message repeats it. Even so, do not expose it publicly: a run's key is enough to open a session on a shared server.
- **express.json() is forbidden**: `SSEServerTransport` reads the request stream directly. With a global body parser it fails with `stream is not readable`. Do not add `app.use(express.json())`.
- **Only headless Chromium in the image**: the server launches Chromium with no window (`lib/browser.js`), so the Dockerfile installs only Playwright's headless shell, with the `playwright` that `package-lock.json` pins: library and browser cannot end up on different versions. Launching Firefox, WebKit or a windowed Chromium (`headless: false`, `channel`) means changing the Dockerfile's `playwright install`.
