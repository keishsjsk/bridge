# SignBridge — Demo Day product design

Date: 2026-12-01. Status: draft for approval.

## Intent

SignBridge reduces the barrier between deaf and hearing people in **everyday conversation**. Today it is a prototype (`index.html` + `server.js`) where each browser trains its own static gestures. For Demo Day it must become a working product: a real database for the sign dictionary, recognition that understands moving signs and where the hand is relative to the face, and sentences instead of single words.

Language: **Kazakh Sign Language (KSL)**. Sentences are shown in **both Kazakh and Russian**.

## Constraints (from the user)

- **No paid services.** Nothing runs in the cloud for now.
- **Everything runs on the user's laptop**: the site, the server, the data. The demo is on that laptop (webcam).
- Docker is allowed but is not installed on the laptop today.
- The LLM is **Claude through the user's existing paid subscription** (the `claude` CLI installed on the laptop), not a paid API key.
- "For now": the design must not block moving to a hosted setup later.
- **Signs are recorded by another person on their own laptop.** Code is shared through a private GitHub repo; the dictionary auto-syncs through `dictionary/signbridge-dictionary.json`: the server rewrites it after every dictionary change and loads it on start (the file is the source of truth, so deletions propagate too). People only commit/push and pull.

## Goals

1. **Sign → text with face context.** Same handshape at the chin vs the forehead = different signs.
2. **Moving signs.** A sign is a short movement (≈0.5–2 s), not a frozen pose.
3. **Sentences.** A sequence of recognized signs becomes a grammatical sentence in Kazakh and Russian.
4. **Real database** for the dictionary and usage log, on the laptop.
5. **Checkable usage numbers** for course traction reports.
6. Keep the existing **speech → captions** tab working (ru / kk / en).

## Non-goals (now)

- Speech → signs display (postponed by the user). Sign recordings are stored so they can be replayed later.
- Training our own neural network — the **future goal (approach B)**. Recordings collected now become its dataset.
- Cloud hosting, accounts, phones as the demo device.
- Full KSL vocabulary. Demo target is 30–50 everyday signs.
- Fluent continuous signing: signers pause briefly between signs.

## Anti-goals

- Storing video or photos of people. Only landmark numbers are stored.
- Inflated or fabricated usage numbers.
- The server reachable from other machines on the network by default.

## Approaches considered

- **A. Extend the web app** (chosen): browser-side MediaPipe hands + face, motion templates compared with a few-shot method, sentences from Claude.
- **B. Train our own neural model**: needs hundreds of samples per sign; future goal.
- **C. Native app**: rewrite with no demo benefit. Rejected.

Storage options considered (my call: **SQLite**):
- **SQLite file via Node's built-in `node:sqlite`** (chosen): a real SQL database in one file, zero installs, zero dependencies, easy to back up. Schema stays plain SQL so it ports to Postgres later.
- Postgres in Docker: closer to a future hosted setup, but needs Docker Desktop installed and running before every demo — one more thing to fail on stage.
- Browser localStorage (today): not a real database, per-browser, lost on cache clear.

LLM options considered (my call: **`claude -p` from the server**):
- **Server runs the installed `claude` CLI in print mode** (chosen) with a small fast model; uses the user's subscription, no key in code.
- Anthropic API key: costs money — excluded.
- Local open model (Ollama): free but heavy downloads and weak Kazakh.

## Design

### Server (`server.js`, Node, no framework)

- Serves the static frontend and a small JSON API. Binds **127.0.0.1 only**.
- Database: `data/signbridge.db` (SQLite, git-ignored). Tables:
  - `signs`: `id`, `gloss` (stable key), `kk`, `ru`, `created_at`.
  - `sign_samples`: `id`, `sign_id`, `frames` (JSON landmark sequence: hands + face anchor points), `source` (camera / video), `created_at`.
  - `events`: `id`, `session_id`, `type` (`session_start`, `sign_recognized`, `sentence_built`, `captions_started`), `meta` (JSON), `created_at`.
- API: list signs+samples; create/rename/delete sign; add/delete sample; `POST /api/sentence`; `POST /api/event`; `GET /api/stats`; export/import the whole dictionary as a JSON file (backup and moving to another laptop).
- `POST /api/sentence`: takes a gloss list, runs `claude -p` with a fixed prompt asking for JSON `{kk, ru}`, timeout ~20 s, one call at a time. Glosses are passed as data, never as shell text (spawn with args, no shell). On failure the client shows the raw gloss sequence.
- One-command start (`npm start` or `node server.js`); optional `Dockerfile` later, not required.

### Recognition (browser)

- MediaPipe **HandLandmarker + FaceLandmarker** (same library already used).
- Per frame features: handshape per hand (existing normalized points) + wrist and index-tip position **relative to face anchors** (nose tip as origin, scaled by face width) + which hands are present.
- A **sign segment** ends when motion stops for ~0.3 s or hands leave the frame.
- Segment compared to all samples with **DTW**; nearest-neighbour vote with a distance threshold; below threshold → "?".
- Old static samples are incompatible and are dropped; signs are re-recorded.
- MediaPipe model files are cached locally by the server after first download so the demo does not depend on the venue's internet (Claude sentences still need internet; fallback is the gloss line).

### Sentences

- Recognized signs accumulate as an editable gloss line (remove last, clear).
- End of phrase: hands out of frame ≥1 s, or a "Готово" button.
- Reply shows Kazakh and Russian together, with a speak button (Russian voice; Kazakh only if the laptop has a Kazakh voice, otherwise hidden).

### Dictionary screen

- Create a sign: gloss + Kazakh word + Russian word.
- Record samples from camera (hold button for one movement) or from video files (existing feature, extended with face).
- Sample counts per sign; replay a sample as a skeleton to check it; delete bad samples.
- Consent line: the signer confirms their hand/face point data is stored in the dictionary.
- Target: 3–5 samples per sign.

### Usage stats

- Stats view from `events`: sessions per day, active sessions (≥1 sign recognized), signs recognized, sentences built, captions sessions.
- Honest limit: all usage is on one laptop, so these numbers prove demo/test usage, not real customers.

## What the user must do

- Record 30–50 everyday KSL signs with the team (ideally with a native signer — still to confirm).
- Keep the `claude` CLI logged in on the laptop.

## Left to the builder

- Feature weights, DTW window, thresholds, stillness timing — tune on real recordings.
- Frontend file split (no build step, plain ES modules).
- Prompt wording, SQL, stats layout.
