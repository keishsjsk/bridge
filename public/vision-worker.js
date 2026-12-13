// Module workers have no importScripts/document; the bundle needs one of them to load its wasm loader.
self.importScripts = (...urls) => { for (const u of urls) { const x = new XMLHttpRequest(); x.open('GET', u, false); x.send(); (0, eval)(x.responseText); } };

let hand, face, pose, last = 0;
const delegates = {};
const stamp = () => (last = Math.max(performance.now(), last + 0.001)); // strictly increasing across all models

const toHands = res => {
  const hd = res.handedness ?? res.handednesses ?? [];
  return res.landmarks.map((lm, i) => ({ lm, side: hd[i]?.[0]?.categoryName || 'Right' }));
};

const init = (async () => {
  try {
    const mp = await import('/mp/vision_bundle.mjs');
    const files = await mp.FilesetResolver.forVisionTasks('/mp/wasm');
    const make = async (name, Cls, path, extra) => {
      const opts = d => ({ baseOptions: { modelAssetPath: path, delegate: d }, runningMode: 'VIDEO', canvas: new OffscreenCanvas(1, 1), ...extra });
      try { const m = await Cls.createFromOptions(files, opts('GPU')); delegates[name] = 'GPU'; return m; }
      catch { const m = await Cls.createFromOptions(files, { ...opts('CPU'), canvas: undefined }); delegates[name] = 'CPU'; return m; }
    };
    hand = await make('hand', mp.HandLandmarker, '/mp/hand_landmarker.task', { numHands: 2 });
    face = await make('face', mp.FaceLandmarker, '/mp/face_landmarker.task', { numFaces: 1 });
    try { pose = await make('pose', mp.PoseLandmarker, '/mp/pose_landmarker.task', { numPoses: 1 }); } catch (e) { console.warn('pose model unavailable, recognising hands + face only', e); }
    postMessage({ type: 'ready', pose: !!pose, delegates });
  } catch (e) { postMessage({ type: 'error', message: e.message }); }
})();

onmessage = async ({ data: { id, bitmap } }) => {
  try {
    await init;
    if (!hand || !face) throw new Error('модель не загружена');
    const hands = toHands(hand.detectForVideo(bitmap, stamp()));
    const faceLm = face.detectForVideo(bitmap, stamp()).faceLandmarks[0] || null;
    const poseLm = pose ? (hands.length ? pose.detectForVideo(bitmap, stamp()).landmarks[0] ?? null : null) : undefined;
    postMessage({ id, hands, faceLm, poseLm });
  } catch (e) { postMessage({ id, error: e.message }); }
  finally { bitmap.close(); }
};
