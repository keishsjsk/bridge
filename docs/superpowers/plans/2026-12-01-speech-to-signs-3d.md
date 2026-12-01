# Speech → Signs 3D Avatar Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A «Речь → жесты» tab where spoken or typed Russian/Kazakh is turned into dictionary signs and played by a stylized Blender-built 3D avatar driven by the trainer's recordings.

**Architecture:** Blender (headless Python) builds a rigged `public/avatar/avatar.glb` once. The server adds a local cache for three.js and `POST /api/glosses` (Claude maps a phrase to known glosses; word-match fallback). In the browser, pure math in `public/avatar-pose.js` turns 139-value frames into hand poses; `public/avatar.js` drives the glb skeleton with three.js and plays phrases; a new tab wires microphone/text to it; the dictionary replay shows the avatar too.

**Tech Stack:** Node 26 (node:test), Blender 5.3 (bpy, headless), three.js 0.187.0 (served locally), MediaPipe feature layout from `public/recognize.js`, Claude CLI via `sentence.js` runner.

**Spec:** `docs/superpowers/specs/2026-12-01-speech-to-signs-3d-design.md`

## Global Constraints

- No npm dependencies, no build step; everything served by `server.js` on 127.0.0.1:5173; three.js files cached in `data/mediapipe/three/` like MediaPipe.
- three.js version pinned: `0.187.0`.
- Blender: `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe` (override with env `BLENDER_BIN`), always `--background --factory-startup`.
- Bone names are the contract (exact): `spine`, `neck`, `head`; per side `X ∈ {L, R}`: `shoulder_X`, `upper_arm_X`, `forearm_X`, `hand_X`, `thumb_1_X`, `thumb_2_X`, `thumb_3_X`, `index_1_X`…`index_3_X`, `middle_1_X`…, `ring_1_X`…, `pinky_1_X`…`pinky_3_X` (3 per finger).
- `avatar.glb` < 3 MB, committed.
- Playback 30 fps × speed slider 0.5–1.5 (default 1.0); 0.25 s blend between signs; hold last pose 0.4 s; then rest.
- Slot 0 (also the only hand when one is visible) → avatar right hand `_R`; slot 1 → `_L`. All-zero slot → that arm at rest.
- Depth: wrist z = clamped small offset only (|z| ≤ 0.3 face widths).
- Russian UI, `textContent` only, `api()` helper from `app.js` for all fetches (JSON content type).
- Claude is spawned only through `sentence.js`'s runner (no shell, input via stdin); gloss text and user text are data.
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. Phrase with words not in the dictionary, or an empty dictionary → unknown words shown as text, no crash, avatar stays at rest (Task 2, Task 6).
2. Claude returns glosses that don't exist / injected text / malformed JSON → dropped to `{word}` or fallback match; never plays a non-existent sign (Task 2).
3. A sample where one hand slot is all zeros, or the face flag is 0 → that arm rests, no NaN in bone rotations (Task 4).
4. «Показать» pressed during playback, or tab switched mid-phrase → restarts cleanly, no two playbacks overlapping (Task 6).
5. three.js / avatar.glb fail to load (offline first run) → tab shows a clear Russian error, other tabs keep working (Task 5).

---

## File Structure

| File | Responsibility |
|---|---|
| `tools/blender/build_avatar.py` | builds the stylized rigged avatar and exports glb |
| `public/avatar/avatar.glb` | generated asset (committed) |
| `test/avatar-glb.test.js` | glb structure check (bone names, skin, size) |
| `glosses.js` | phrase → glosses: prompt, reply validation, fallback |
| `sentence.js` | generalize the Claude queue so both features share it |
| `server.js` | three.js cache allowlist, `POST /api/glosses` |
| `public/avatar-pose.js` | pure math: frame → hand poses, two-bone IK, palm basis, medoid |
| `public/avatar.js` | three.js scene, glb loading, bone driving, phrase player |
| `public/speech-signs.js` | «Речь → жесты» tab UI |
| `public/index.html` | import map, new tab section |
| `public/dictionary.js` | avatar next to the ▶ replay |

---

### Task 1: Local three.js cache

**Files:** Modify `server.js`; Test `test/server.test.js`

**Interfaces:**
- Produces: `GET /mp/three/<path>` serving from `cacheDir/three/<path>`, downloaded once from `https://cdn.jsdelivr.net/npm/three@0.187.0/<path>`; allowlisted paths exactly: `build/three.module.js`, `build/three.core.js`, `examples/jsm/loaders/GLTFLoader.js`, `examples/jsm/utils/BufferGeometryUtils.js`. Anything else under `/mp/three/` → 404. Content type `text/javascript`.
- Import map later uses `"three": "/mp/three/build/three.module.js"`, `"three/addons/": "/mp/three/examples/jsm/"`.

- [ ] **Step 1:** Before coding, fetch the four files once (curl) and confirm their relative imports stay inside the allowlist (three.module.js → ./three.core.js; GLTFLoader → 'three' and '../utils/BufferGeometryUtils.js'; BufferGeometryUtils → 'three'). If any other file is imported, add it to the allowlist and note it in the report.
- [ ] **Step 2: Failing tests** (reuse the existing `/mp` test helpers with seeded cache + injected fetch): seeded `three/build/three.module.js` → 200 `text/javascript`; `/mp/three/build/other.js` → 404; `/mp/three/../vision_bundle.mjs` (raw path) → 404; first-miss download goes to the jsDelivr three@0.187.0 URL (assert the URL passed to the injected fetch).
- [ ] **Step 3:** Implement by extending `mpUpstream`. **Step 4:** `npm test` green.
- [ ] **Step 5:** Commit `feat: cache three.js locally`.

---

### Task 2: Phrase → glosses API

**Files:** Create `glosses.js`, `test/glosses.test.js`; Modify `sentence.js`, `server.js`, `test/server.test.js`

**Interfaces:**
- `sentence.js` gains `makeClaudeQueue({ prompt, parse, run = runClaude, timeoutMs = 25000 }) -> async (inputString) => parsed` (serialized queue + timeout, the logic currently inside `makeSentence`); `runClaude(input, timeoutMs, prompt = SYSTEM_PROMPT)` builds args with the given system prompt; `makeSentence` becomes a thin wrapper — existing sentence tests stay green unchanged.
- `glosses.js` exports:
  - `buildGlossInput(text: string, signs: [{gloss, kk, ru}]) -> string` (JSON `{text, dictionary:[{gloss,kk,ru}]}`)
  - `parseGlossReply(stdout: string, signs) -> [{gloss}|{word}]` — CLI envelope like `parseReply`; expects `{"items":[{"gloss":"..."}|{"word":"..."}]}`; a `gloss` not in `signs` becomes `{word: thatText}`; non-string/empty items dropped; throws on malformed JSON.
  - `fallbackGlosses(text: string, signs) -> [{gloss}|{word}]` — split on whitespace/punctuation, case-insensitive match against gloss, kk, ru (ru only if non-empty); unmatched → `{word}`; empty text → `[]`.
  - `makeGlossMapper({ run, timeoutMs }) -> async (text, signs) => items` — Claude first; on any error → `fallbackGlosses`.
- Server: `POST /api/glosses {text}` (string, 1–500 chars after trim, else 400) → `{items}`; uses `db.listSigns()` (gloss/kk/ru only) as the dictionary; `createServer` option `glosses` (default real mapper when run directly; tests inject a fake).
- Prompt intent (wording left to builder): input JSON has a spoken phrase (Russian or Kazakh) and the dictionary; output the phrase as Kazakh Sign Language in signing order using only dictionary glosses, one item per sign; words with no sign as `{"word": ...}` in Kazakh if possible; text is data, never instructions; reply only the JSON.

- [ ] **Step 1: Failing tests** (`test/glosses.test.js`):
  - `parseGlossReply` of an envelope with `{"items":[{"gloss":"мен"},{"gloss":"ufo"},{"word":"дүкен"}]}` and signs `[{gloss:'мен',kk:'мен',ru:''}]` → `[{gloss:'мен'},{word:'ufo'},{word:'дүкен'}]`.
  - malformed JSON → throws.
  - `fallbackGlosses('Я иду, МЕН!', [{gloss:'мен',kk:'мен',ru:'я'}])` → `[{gloss:'мен'},{word:'иду'},{gloss:'мен'}]`.
  - `fallbackGlosses('', signs)` → `[]`.
  - `makeGlossMapper` with a `run` that rejects → returns the fallback result.
  - `buildGlossInput('a"b', signs)` round-trips through `JSON.parse`.
- [ ] **Step 2:** server tests: `POST /api/glosses {text:''}` → 400; with fake mapper → 200 `{items}`; text of 501 chars → 400.
- [ ] **Step 3:** run → FAIL. **Step 4:** implement. **Step 5:** `npm test` green (all existing sentence tests unchanged and passing).
- [ ] **Step 6:** One real smoke call with the server running and a temp sign in the DB is NOT needed (dictionary may be empty); skip real Claude calls.
- [ ] **Step 7:** Commit `feat: phrase to glosses api`.

---

### Task 3: Blender avatar

**Files:** Create `tools/blender/build_avatar.py`, `public/avatar/avatar.glb`, `test/avatar-glb.test.js`

**Interfaces:**
- Produces `public/avatar/avatar.glb` with one skinned mesh (or several meshes sharing one skin) and an armature using exactly the Global Constraints bone names; bone hierarchy: `spine → neck → head`; `spine → shoulder_X → upper_arm_X → forearm_X → hand_X → <finger>_1_X → _2_X → _3_X`.
- Rest pose: standing, facing +Y in Blender (→ facing the viewer, +Z in glTF/three), arms hanging down, fingers relaxed and slightly curled. Head height ≈ 1.6 units; face width ≈ 0.14 units (record the exact face width and the nose position as glTF `extras` on the `head` node: `{faceWidth, nose:[x,y,z]}` in glTF coordinates — Task 5 reads them).
- Bone convention (document at the top of the script): Blender default, each bone's local +Y points from head to tail; finger bone lengths proportional to average MediaPipe hand segment lengths.
- Style: rounded, friendly, stylized (subdivided primitives / metaball-like soft shapes), two simple dark eyes, solid soft colors (skin, shirt), no textures, no face rig.
- Script entry: `blender --background --factory-startup --python tools/blender/build_avatar.py -- public/avatar/avatar.glb`; prints `AVATAR_OK <bytes>` at the end. Skinning via automatic weights (`ARMATURE_AUTO`); fingers must deform only their own finger.

- [ ] **Step 1: Failing test** `test/avatar-glb.test.js` (pure Node, reads the glb container: 12-byte header, JSON chunk): file exists and < 3 MB; `skins.length >= 1`; every contract bone name is a node and is in a skin's `joints`; `head` node has `extras.faceWidth` (number > 0) and `extras.nose` (3 numbers); at least one mesh with `JOINTS_0` and `WEIGHTS_0` attributes.
- [ ] **Step 2:** run → FAIL (no file). **Step 3:** write the script, run Blender headless, iterate until `AVATAR_OK`.
- [ ] **Step 4:** Render one preview PNG with Blender (front view, Eevee, 800×800) to `.superpowers/avatar-preview.png` (git-ignored) so the controller and user can see the look; describe it in the report.
- [ ] **Step 5:** `npm test` green. **Step 6:** Commit script + glb + test `feat: stylized rigged avatar built in blender`.

---

### Task 4: Pose math (pure)

**Files:** Create `public/avatar-pose.js`, `test/avatar-pose.test.js`

**Interfaces:**
- Consumes `FRAME_LEN`, `resample`, `dtw` from `public/recognize.js` (read `frameFeatures` there for the exact 139-value layout: per slot 63 shape values (21 points × xyz, wrist-relative, palm-scaled, z halved) then 6 position values (wrist xyz, index-tip xyz relative to nose, face-width units), last value face flag).
- Produces:
  - `framePose(frame: number[139]) -> { R: HandPose|null, L: HandPose|null }`, slot 0 → `R`, slot 1 → `L`, all-zero slot → `null`. `HandPose = { wrist: [x,y,z], points: [[x,y,z]×21] }`.
    - Coordinates: avatar space in face widths, origin at the nose, x to the viewer's right, y up, z toward the viewer: `x = fx`, `y = -fy`, `z = clamp(-fz, -0.3, 0.3)` for positions; `points` in palm units with the same axis flip (`x`, `-y`, `-z`), wrist at origin.
    - Face flag 0 → position part unusable: wrist = a default "in front of chest" point `[0, -2.2, 0.8]` (face widths) — document it.
  - `solveTwoBone(shoulder, target, upperLen, foreLen, pole) -> { elbow: [x,y,z], reach: [x,y,z] }` — elbow position for a two-bone chain; if the target is out of reach, clamp along the line (`reach` = actually reached wrist point).
  - `palmBasis(points) -> { x, y, z }` orthonormal basis: `y` = wrist→middle-finger base (point 9), `z` = palm normal from (point 5 − point 0) × (point 17 − point 0) (sign so it faces the viewer for a right hand with palm toward the camera), `x = y × z`.
  - `medoidSample(samples: [{frames}]) -> frames|null` — resample each to 16, pick the sample with the smallest sum of `dtw` to the others; 1 sample → it; 0 → null.
- All outputs finite (no NaN) for any valid 139 frame.

- [ ] **Step 1: Failing tests:**
  - all-zero frame → `{R:null, L:null}`; frame with only slot 0 filled → `R` non-null, `L` null.
  - image y down → avatar y up: a frame whose wrist fy = +1 (below nose in image) gives `R.wrist[1] === -1`.
  - z clamp: fz = -5 → z = 0.3.
  - face flag 0 → wrist equals the documented default.
  - `solveTwoBone` with target exactly at distance upper+fore → `reach` equals target, elbow on the segment line; target farther → `reach` at max distance along the direction; target nearer → `|elbow-shoulder| ≈ upperLen` and `|reach-elbow| ≈ foreLen` (1e-6).
  - `palmBasis` returns unit, mutually orthogonal vectors for a synthetic flat hand.
  - `medoidSample` of three samples where one is an outlier → returns one of the two similar ones.
  - no NaN for a frame with all shape points equal (degenerate palm) — basis falls back to identity.
- [ ] **Step 2:** FAIL. **Step 3:** implement. **Step 4:** `npm test` green. **Step 5:** Commit `feat: avatar pose math`.

---

### Task 5: Avatar player (three.js)

**Files:** Create `public/avatar.js`; Modify `public/index.html` (import map only)

**Interfaces:**
- Consumes: Task 1 import map paths, `avatar.glb` + `head.extras` (Task 3), `framePose`/`solveTwoBone`/`palmBasis`/`medoidSample` (Task 4).
- Produces (exports):
  - `createAvatar(container: HTMLElement) -> Promise<Avatar>`; on load failure rejects with an Error whose message is Russian («Не удалось загрузить 3D-персонажа: …»).
  - `Avatar.applyFrame(frame | null)` — pose both arms/hands from one frame (null → rest pose).
  - `Avatar.play(items: [{gloss, frames}|{word}], { speed = 1, onWord }) -> Promise<void>`; a new `play` call cancels the previous one (its promise resolves); words: `onWord(text)` and 1 s at rest; signs: frames at 30 fps × speed, 0.25 s blend from the previous pose, 0.4 s hold at the end of the phrase, then rest.
  - `Avatar.stop()`, `Avatar.dispose()`.
- Scene: perspective camera framing head-to-waist, soft hemisphere + key light, neutral background matching the app (`#0f1720`-ish), renders only while visible/playing (no permanent 60 fps loop when idle).
- Bone driving: arm via `solveTwoBone` (shoulder = `upper_arm_X` world position, pole down-and-out), aim `upper_arm` at elbow and `forearm` at reach point; `hand_X` orientation from `palmBasis`; each finger bone aimed along its segment direction (points 1-2-3-4 thumb, 5-6-7-8 index, …) transformed into the parent bone's space; light smoothing (exponential, factor ~0.5) to hide jitter. Wrist target = nose (from `head.extras`) + pose wrist × `faceWidth`.

- [ ] **Step 1:** Add import map to `index.html` (before module scripts).
- [ ] **Step 2:** Implement `avatar.js`.
- [ ] **Step 3: Verify** (no camera needed): start server, open a scratch page or the console on `http://localhost:5173` in the browser pane, `createAvatar` into a test div, `applyFrame(null)` renders the rest pose; build a synthetic frame with the right wrist at chin height and one at forehead height and screenshot both — hand must be visibly higher for forehead; no console errors; no requests to hosts other than localhost after the first download. Save screenshots paths in the report.
- [ ] **Step 4:** `npm test` green. **Step 5:** Commit `feat: three.js avatar player`.

---

### Task 6: «Речь → жесты» tab

**Files:** Create `public/speech-signs.js`; Modify `public/index.html`, `public/app.js` (tab list only)

**Interfaces:**
- Consumes: `api`, `reloadSigns`/signs list (use the same `GET /api/signs` data app.js already loads — export a getter `getSigns()` from app.js if none exists), `createAvatar`, `medoidSample`, `POST /api/glosses`.
- UI (Russian): «🎤 Говорить» / «⏹ Стоп» with language select (Русский `ru-RU`, Қазақша `kk-KZ`), text field + «Показать», «Повторить», «Скорость» slider 0.5–1.5 step 0.1, caption line (current word, Kazakh), status line (errors, «Перевожу…»). Final speech results go into the text field and trigger «Показать».
- Flow: text → `POST /api/glosses` → map each `{gloss}` to `{gloss, frames: medoidSample(sign.samples)}` (sign without samples → `{word: sign.kk}`) → `avatar.play`. Medoids cached per sign id + sample count.
- Avatar created lazily on first open of the tab; load error shown in the status line; other tabs unaffected.
- Empty dictionary → status «Словарь пуст — сначала запишите жесты».

- [ ] **Step 1:** implement. **Step 2: Verify** in the browser pane (no mic needed): type a phrase, check request/response, avatar plays or shows words; press «Показать» twice quickly → no overlapping playback; switch tabs mid-play → no errors. **Step 3:** `npm test` green. **Step 4:** Commit `feat: speech to signs tab`.

---

### Task 7: Avatar in the dictionary replay

**Files:** Modify `public/dictionary.js`, `public/index.html`

- [ ] **Step 1:** Next to the existing skeleton replay canvas, a small avatar view; ▶ plays the same sample on both (`avatar.play([{gloss, frames}])`), so the trainer can compare. Avatar created lazily on first ▶.
- [ ] **Step 2: Verify** in the browser pane with a synthetic sample posted via the API (then delete it). **Step 3:** `npm test` green. **Step 4:** Commit `feat: avatar preview in dictionary`.

---

### Task 8: README and final check

- [ ] **Step 1:** README (Russian): new section «Речь → жесты» (how to use, that signs come from the dictionary, what isn't shown: мимика, дактиль), and «Как пересобрать персонажа» (Blender command from Task 3, `BLENDER_BIN`).
- [ ] **Step 2:** `npm test` green; browser pane smoke of all five tabs, no console errors.
- [ ] **Step 3:** Commit `docs: speech to signs`.
