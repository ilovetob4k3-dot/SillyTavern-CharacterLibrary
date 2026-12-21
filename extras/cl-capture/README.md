# cl-capture

A small Cloudflare Worker that Character Library's Saucepan capture points a temporary custom
provider at. Saucepan's servers send the assembled prompt (card, retrieved lore) to a chatter's
custom provider; this Worker stores each request for 15 minutes under a per-run id and answers
with one word. cl-helper reads it back with a separate key, then deletes it.

## Deploy

1. Create a Worker named `cl-capture` from `worker.js` (module syntax).
2. Bindings:
   - Durable Object namespace `BOX`, class `CaptureBox` (migration `v1`, `new_sqlite_classes: ["CaptureBox"]`).
   - Secret `CAPTURE_SECRET`: a random string. Saucepan gets it as the provider's API key.
   - Secret `READ_SECRET`: a different random string. Only Character Library gets it.
3. Enable the workers.dev route.
4. In Character Library: Settings > Online > Saucepan > Capture Endpoint, paste
   `https://cl-capture.<your-subdomain>.workers.dev/#capture=<CAPTURE_SECRET>&read=<READ_SECRET>`.

To rotate the keys, change both secrets and paste the new link.

## Routes

- `POST /v1/chat/completions`, `Authorization: Bearer <CAPTURE_SECRET>.<captureId>`: stores the body, answers `(captured)` (streamed when asked).
- `GET /v1/models`, same auth.
- `GET /captures/<captureId>`, `Authorization: Bearer <READ_SECRET>`: the stored requests (`?clear=1` deletes them after reading).
- `DELETE /captures/<captureId>`, same auth.
