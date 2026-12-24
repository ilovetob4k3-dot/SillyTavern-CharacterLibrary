# cl-capture

A small Cloudflare Worker that Character Library's Saucepan capture points a temporary custom
provider at. Saucepan's servers send the assembled prompt (card, retrieved lore) to a chatter's
custom provider; this Worker stores each request for 15 minutes under a per-run id and answers
with one word. cl-helper reads it back with a separate key, then deletes it.

## Deploy

1. Create a Worker named `cl-capture` from `worker.js` (module syntax).
2. Bindings:
   - Durable Object namespace `BOX`, class `CaptureBox` (migration `v1`, `new_sqlite_classes: ["CaptureBox"]`).
   - Secret `CAPTURE_SECRET`: a random string. Saucepan never sees it: each run's provider gets a key
     made from it for that run alone (HMAC-SHA256 of the capture id), good for that capture id only.
   - Secret `READ_SECRET`: a different random string. Only Character Library gets it.
3. Enable the workers.dev route.
4. In Character Library: Settings > Online > Saucepan > Capture Endpoint, paste
   `https://cl-capture.<your-subdomain>.workers.dev/#capture=<CAPTURE_SECRET>&read=<READ_SECRET>`.

To rotate the keys, change both secrets and paste the new link.

## Routes

- `POST /v1/chat/completions`, `Authorization: Bearer <runKey>.<captureId>`, where runKey is
  base64url(HMAC-SHA256(CAPTURE_SECRET, captureId)): stores the body (up to 7 MB), answers `(captured)`
  (streamed when asked). The older `<CAPTURE_SECRET>.<captureId>` is still accepted, for a cl-helper
  before 1.15.0. Everything under a capture id is deleted 15 minutes after its first request.
- `GET /v1/models`, same auth.
- `GET /captures/<captureId>`, `Authorization: Bearer <READ_SECRET>`: the stored requests (`?clear=1` deletes them after reading).
- `DELETE /captures/<captureId>`, same auth.

To retire the older key form completely, change both secrets and paste the new link (above).

## Tests

`node --import ./test/loader.mjs --test test/worker.test.mjs` (from this folder) runs the Worker
against a fake Durable Object namespace.
