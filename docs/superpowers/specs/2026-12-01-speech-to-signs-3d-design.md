# SignBridge — Speech → signs with a 3D avatar

Date: 2026-12-01. Status: draft for approval.

## Intent

The other half of the conversation: a hearing person speaks, and a stylized 3D character on screen shows the phrase in Kazakh Sign Language, so a deaf person can read it. Movements come from the trainer's own recordings in «Словарь» — the same data used for recognition — so every recorded sign is immediately available in 3D with no hand animation.

## Decided by the user

- 3D avatar built in **Blender** (installed: `C:\Program Files\Blender Foundation\Blender 5.3\blender.exe`, driven headless by Python scripts).
- Motion source: **the dictionary recordings** (approach A), not hand-keyframed animation.
- Look: **stylized** (soft, simple, friendly — not realistic).
- Rendering: **live 3D in the browser** (three.js), not pre-rendered videos.

## Constraints (unchanged from the main design)

Everything runs on the laptop, no paid services, no npm dependencies, works offline except Claude, 127.0.0.1 only, Russian UI, nothing but landmark numbers stored.

## Goals

1. New tab **«Речь → жесты»**: microphone (ru / kk, Chrome SpeechRecognition as in «Речь → текст») and a text field as a fallback.
2. Phrase → ordered list of dictionary glosses (Kazakh Sign Language word order) by Claude; words with no sign are listed as text.
3. The avatar plays the signs one after another from recordings, with smooth transitions, and the current word is captioned under it (Kazakh word).
4. Works with whatever is in the dictionary right now; new recordings appear without any extra step.

## Non-goals

- Facial expressions, mouth movement, head turns, shoulders/body language (not in the recordings).
- Fingerspelling unknown words (no alphabet recorded yet).
- Realistic human look; mobile phones.
- New stats/event types (would need a DB migration) — later.

## Approaches considered

- **A. Live rigged avatar in three.js** (chosen): Blender builds the model once; the browser drives its bones from recordings every frame.
- B. Pre-rendered Blender videos per sign: prettier, but every new/changed sign needs a re-render, videos bloat git, transitions are hard cuts. Rejected.
- C. Procedural figure in three.js without Blender: fastest, looks cheap, user asked for Blender. Rejected.

## Design

### 1. Avatar asset (Blender)

- `tools/blender/build_avatar.py` — a committed, reproducible script: `blender --background --factory-startup --python tools/blender/build_avatar.py -- public/avatar/avatar.glb`.
- Stylized character: rounded head with simple eyes, neck, torso to the waist, two arms, two detailed hands. Soft solid colors, no textures. Target file size < 3 MB.
- Skeleton with fixed bone names (the contract with the browser): `spine`, `neck`, `head`, and per side `L`/`R`: `shoulder_X`, `upper_arm_X`, `forearm_X`, `hand_X`, and fingers `thumb_1_X..thumb_3_X`, `index_1_X..`, `middle_…`, `ring_…`, `pinky_…` (3 bones each). Rest pose: arms down, fingers relaxed.
- Exported as glTF binary (`.glb`) with skinning, committed to git.

### 2. three.js, offline

- three.js (fixed version) and its `GLTFLoader` are served by the server from the same local cache as MediaPipe (download once from jsDelivr, allowlisted paths), loaded through an import map in `index.html`.

### 3. Pose from a recording (pure, testable)

- `public/avatar-pose.js`: turns one stored frame (139 features) into bone targets:
  - wrist target position relative to the head: from the face-relative wrist features (nose origin, face-width units) scaled to the avatar's face width;
  - arm: two-bone IK (shoulder → elbow → wrist) toward that target, elbow pointing down/out;
  - hand orientation from the palm vectors (wrist→index base, wrist→pinky base) in the shape points;
  - each finger bone rotation from consecutive finger point directions.
- Recordings are unmirrored camera frames, so the avatar facing the viewer reproduces the signer as seen by a person opposite them. Slot 0 (or the single visible hand) drives the avatar's right hand, slot 1 the left. A slot with all zeros keeps that arm at rest.
- Per sign, play the most typical sample (medoid by DTW among its samples).

### 4. Phrase → glosses (server)

- `POST /api/glosses {text}` → `{items: [{gloss} | {word}]}` in signing order. Uses the same Claude CLI runner as sentences with its own prompt and the current dictionary (gloss + kk + ru) as data. The reply is validated: every `gloss` must exist in the dictionary; anything else becomes `{word}`.
- Without Claude (offline/error): fallback match of each word to gloss / kk / ru, case-insensitive, in spoken order.

### 5. Playback (browser)

- `public/avatar.js` (three.js scene: avatar, soft light, neutral background) + the new tab in `index.html`.
- Plays at the recording's frame rate (~30 fps), ~0.25 s blend between signs, returns to rest after the phrase; caption shows the current word; unknown words shown as text for ~1 s.
- Buttons: 🎤 start/stop, text field + «Показать», «Повторить».

## Calls made after builder check (my calls, user may override)

- **Frame rate**: samples have no timestamps; play at a fixed 30 fps (camera loop rate) with a «Скорость» slider (0.5–1.5×, default 1.0). No schema change.
- **Quality bar**: "a deaf viewer recognizes the sign"; ground truth is the trainer. The dictionary's ▶ replay also shows the 3D avatar next to the skeleton so the trainer can compare sign by sign. First build is shown to the user for the look; iteration expected.
- **Hands**: a single visible hand always drives the avatar's right (dominant) hand. With two hands, map by the MediaPipe side label, correcting for the unmirrored image (the builder verifies the label convention with a test frame).
- **Depth**: wrist depth mostly fixed in a plane in front of the body; face-relative z adds a small, clamped offset only.
- **Which sample**: medoid by DTW computed in the browser when the dictionary loads, cached per sign; a sign with one sample uses it; picking a sample by hand is later.
- **Bone axes**: builder's convention, documented in the Blender script; tests check bone names and that the glb loads with a skin.
- **Playback**: «Показать» during playback restarts with the new phrase; hold the last pose 0.4 s, then return to rest.

## What the user must do

- Record signs in «Словарь» (already the plan); the 3D side needs nothing extra.
- Look at the avatar and say if the style fits.

## Left to the builder

- Exact mesh shapes and colors, IK details, smoothing filter, camera framing, prompt wording, three.js version (current stable).
