// Spazio Staff: camera, live check (blink or head turn) and face numbers.
// The face-reading library is loaded only when it is needed.
const LIB = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13/dist/face-api.esm.js";
const MODELS = "https://cdn.jsdelivr.net/npm/@vladmandic/face-api@1.7.13/model/";

let faceapi = null;
let ready = null;

function loadLib() {
  if (!ready) {
    ready = (async () => {
      faceapi = await import(LIB);
      await Promise.all([
        faceapi.nets.tinyFaceDetector.loadFromUri(MODELS),
        faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODELS),
        faceapi.nets.faceRecognitionNet.loadFromUri(MODELS),
      ]);
    })().catch((e) => { ready = null; throw e; });
  }
  return ready;
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function ear(pts) { // how open one eye is
  return (dist(pts[1], pts[5]) + dist(pts[2], pts[4])) / (2 * dist(pts[0], pts[3]));
}
function eyes(lm) {
  const p = lm.positions;
  return (ear(p.slice(36, 42)) + ear(p.slice(42, 48))) / 2;
}
function yaw(lm) { // about 0.5 when looking straight at the camera
  const p = lm.positions;
  return (p[30].x - p[0].x) / (p[16].x - p[0].x);
}

function overlay(title) {
  const el = document.createElement("div");
  el.id = "cam";
  el.innerHTML = `
    <div class="cam-top"><b>${title}</b><button type="button" class="cam-x">Cancel</button></div>
    <div class="cam-stage"><video playsinline muted autoplay></video><div class="cam-oval"></div></div>
    <p class="cam-msg">Opening the camera…</p>`;
  document.body.appendChild(el);
  return el;
}

async function openCamera(title) {
  const el = overlay(title);
  const video = el.querySelector("video");
  const msg = el.querySelector(".cam-msg");
  const state = { cancelled: false };
  el.querySelector(".cam-x").onclick = () => { state.cancelled = true; };
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 640 } }, audio: false });
  } catch (e) {
    el.remove();
    throw new Error("The camera could not be opened. Please allow the camera for this page and try again.");
  }
  video.srcObject = stream;
  await video.play().catch(() => {});
  const close = () => { stream.getTracks().forEach((t) => t.stop()); el.remove(); };
  return { el, video, msg, state, close };
}

async function detect(video) {
  return faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.5 }))
    .withFaceLandmarks(true).withFaceDescriptor();
}

function selfieFrom(video) {
  const c = document.createElement("canvas");
  c.width = c.height = 240;
  const s = Math.min(video.videoWidth, video.videoHeight);
  c.getContext("2d").drawImage(video, (video.videoWidth - s) / 2, (video.videoHeight - s) / 2, s, s, 0, 0, 240, 240);
  return c.toDataURL("image/jpeg", 0.6);
}

// Office: take several clear photos of a person (for the registered face)
export async function registerFace(name) {
  const cam = await openCamera(name ? `Register ${name}` : "Register your face");
  try {
    cam.msg.textContent = "Getting ready…";
    await loadLib();
    const out = [];
    let photo = null;
    const t0 = Date.now();
    cam.msg.textContent = "Look straight at the camera.";
    while (out.length < 5 && Date.now() - t0 < 30000) {
      if (cam.state.cancelled) throw new Error("Cancelled.");
      const r = await detect(cam.video);
      if (r && r.detection.score > 0.7 && Math.abs(yaw(r.landmarks) - 0.5) < 0.08) {
        out.push(Array.from(r.descriptor));
        if (!photo) photo = selfieFrom(cam.video);
        cam.msg.textContent = `Good. ${out.length} of 5`;
        await wait(500);
      } else {
        cam.msg.textContent = r ? "Look straight at the camera." : "I cannot see a face. Move closer and keep the face in the oval.";
        await wait(150);
      }
    }
    if (out.length < 5) throw new Error("Could not get clear photos. Try again with better light.");
    return { list: out, photo };
  } finally { cam.close(); }
}

// Staff: live check at check-in. They are asked to blink or to turn the head, then a straight photo is taken.
export async function liveFace() {
  const cam = await openCamera("Check yourself");
  try {
    cam.msg.textContent = "Getting ready… (first time takes a little longer)";
    await loadLib();
    const task = Math.random() < 0.5 ? "blink" : "turn";
    const t0 = Date.now();
    let phase = "start"; // start -> challenge -> straight
    let openMax = 0, sawClosed = false, sawTurn = false, steady = 0;
    cam.msg.textContent = "Look straight at the camera.";
    while (Date.now() - t0 < 25000) {
      if (cam.state.cancelled) throw new Error("Cancelled.");
      const r = await detect(cam.video);
      if (!r) { cam.msg.textContent = "I cannot see a face. Keep your face in the oval."; await wait(120); continue; }
      const y = yaw(r.landmarks), e = eyes(r.landmarks);
      if (phase === "start") {
        if (Math.abs(y - 0.5) < 0.1) { steady++; openMax = Math.max(openMax, e); } else steady = 0;
        if (steady >= 4) {
          phase = "challenge";
          cam.msg.textContent = task === "blink" ? "Now blink once." : "Now turn your head slowly to one side.";
        }
      } else if (phase === "challenge") {
        if (task === "blink") {
          openMax = Math.max(openMax, e);
          if (e < openMax * 0.68) sawClosed = true;
          if (sawClosed && e > openMax * 0.85) { phase = "straight"; cam.msg.textContent = "Thank you. Look straight at the camera."; }
        } else {
          if (Math.abs(y - 0.5) > 0.14) sawTurn = true;
          if (sawTurn && Math.abs(y - 0.5) < 0.07) { phase = "straight"; cam.msg.textContent = "Thank you. Look straight at the camera."; steady = 0; }
        }
      } else if (phase === "straight") {
        if (Math.abs(y - 0.5) < 0.08 && r.detection.score > 0.7) steady++; else steady = 0;
        if (steady >= 3) return { descriptor: Array.from(r.descriptor), live: true, selfie: selfieFrom(cam.video) };
      }
      await wait(100);
    }
    throw new Error("The live check did not finish. Please try again in good light.");
  } finally { cam.close(); }
}
