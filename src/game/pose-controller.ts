import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { ActiveGestures, GestureCommand, Landmark, PoseResult } from './types';

interface PoseControllerOptions {
  onPoseResult: (result: PoseResult) => void;
  onFpsUpdate: (fps: number) => void;
}

// MediaPipe pose landmark indices
const NOSE = 0;
const LEFT_SHOULDER = 11;
const RIGHT_SHOULDER = 12;
const LEFT_WRIST = 15;
const RIGHT_WRIST = 16;

// ============================================================
// EMA smoothing
// ============================================================
const EMA_ALPHA = 0.5;

// ============================================================
// Body lean (L/R movement)
// ============================================================
// Dead zone & max as fraction of shoulder width
const LEAN_DEAD_ZONE = 0.12;  // ignore tiny sway
const LEAN_MAX = 0.6;         // full-speed lean

// Sliding-window calibration: continuously track "center" using slow EMA
const CENTER_EMA_ALPHA = 0.005; // very slow drift to follow user re-centering

// ============================================================
// Head tilt (rotation)
// ============================================================
// Shoulder Y difference as fraction of shoulder width
const TILT_ENTER = 0.12;    // must tilt this much to trigger
const TILT_EXIT = 0.06;     // must return within this to re-arm
const TILT_COOLDOWN = 500;  // ms

// ============================================================
// Nod (soft drop / accelerate)
// ============================================================
// Nose drops below shoulder midpoint Y by this fraction of torso height
const NOD_THRESHOLD = 0.08;

// ============================================================
// Hard drop: both wrists above nose
// ============================================================
const HARD_DROP_THRESHOLD = 0.15; // fraction of torso height above nose
const HARD_DROP_COOLDOWN = 1200;

// ============================================================

class LandmarkSmoother {
  private smoothed: Landmark[] = [];
  private alpha: number;

  constructor(alpha: number) {
    this.alpha = alpha;
  }

  update(raw: Landmark[]): Landmark[] {
    if (this.smoothed.length !== raw.length) {
      this.smoothed = raw.map((lm) => ({ ...lm }));
      return this.smoothed;
    }
    for (let i = 0; i < raw.length; i++) {
      const s = this.smoothed[i];
      const r = raw[i];
      s.x += this.alpha * (r.x - s.x);
      s.y += this.alpha * (r.y - s.y);
      s.z += this.alpha * (r.z - s.z);
      s.visibility = r.visibility;
    }
    return this.smoothed;
  }

  reset(): void {
    this.smoothed = [];
  }
}

export class PoseController {
  private poseLandmarker: PoseLandmarker | null = null;
  private video: HTMLVideoElement;
  private animFrameId = 0;
  private running = false;

  private smoother = new LandmarkSmoother(EMA_ALPHA);

  // Sliding-window center X (slow EMA of shoulder midpoint)
  private centerX = -1; // -1 = not yet initialized

  // Head tilt rotation: edge-triggered with hysteresis
  private tiltLeftArmed = true;
  private tiltRightArmed = true;
  private tiltLeftCooldownEnd = 0;
  private tiltRightCooldownEnd = 0;

  // Hard drop
  private hardDropArmed = true;
  private lastHardDropTime = 0;

  // Nod baseline: nose-to-shoulder distance at rest
  private noseBaselineY = -1;

  // FPS
  private frameTimes: number[] = [];
  private options: PoseControllerOptions;

  constructor(video: HTMLVideoElement, options: PoseControllerOptions) {
    this.video = video;
    this.options = options;
  }

  async initialize(): Promise<void> {
    const vision = await FilesetResolver.forVisionTasks(
      'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision/wasm'
    );
    this.poseLandmarker = await PoseLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.5,
      minPosePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
  }

  recalibrate(): void {
    this.smoother.reset();
    this.centerX = -1;
    this.noseBaselineY = -1;
    this.tiltLeftArmed = true;
    this.tiltRightArmed = true;
    this.hardDropArmed = true;
  }

  start(): void {
    this.running = true;
    this.detect();
  }

  stop(): void {
    this.running = false;
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = 0;
    }
  }

  destroy(): void {
    this.stop();
    this.poseLandmarker?.close();
    this.poseLandmarker = null;
  }

  private detect = (): void => {
    if (!this.running || !this.poseLandmarker) return;
    const now = performance.now();

    if (this.video.readyState >= 2) {
      const result = this.poseLandmarker.detectForVideo(this.video, now);
      if (result.landmarks && result.landmarks.length > 0) {
        const raw = result.landmarks[0] as Landmark[];
        const landmarks = this.smoother.update(raw);
        this.options.onPoseResult(this.processLandmarks(landmarks, now));
      }
      this.frameTimes.push(now);
      while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) {
        this.frameTimes.shift();
      }
      this.options.onFpsUpdate(this.frameTimes.length);
    }

    this.animFrameId = requestAnimationFrame(this.detect);
  };

  private processLandmarks(lm: Landmark[], now: number): PoseResult {
    const nose = lm[NOSE];
    const lS = lm[LEFT_SHOULDER];
    const rS = lm[RIGHT_SHOULDER];
    const lW = lm[LEFT_WRIST];
    const rW = lm[RIGHT_WRIST];

    // Reference measurements
    const shoulderWidth = Math.abs(lS.x - rS.x);
    const shoulderMidX = (lS.x + rS.x) / 2;
    const shoulderMidY = (lS.y + rS.y) / 2;
    // Approximate torso height as 1.2 * shoulder width (fallback when hips not visible)
    const torsoHeight = shoulderWidth * 1.2;

    if (shoulderWidth < 0.04) {
      return this.emptyResult(lm, now);
    }

    // =========================================================
    // 1) BODY LEAN → LEFT / RIGHT MOVEMENT
    // =========================================================
    // Initialize or slowly update center X
    if (this.centerX < 0) {
      this.centerX = shoulderMidX;
    } else {
      this.centerX += CENTER_EMA_ALPHA * (shoulderMidX - this.centerX);
    }

    const leanRaw = shoulderMidX - this.centerX; // positive = moved right in raw image
    // In raw front-camera: person moves to THEIR left → body moves RIGHT in image (higher X)
    // We mirror for display, so positive leanRaw = player leaned LEFT visually.
    // We want: player leans left → piece moves left → moveX negative
    // player leans right → piece moves right → moveX positive
    // So invert: moveX = -leanRaw (normalized)

    const leanNorm = leanRaw / shoulderWidth; // normalize by shoulder width
    let moveX = 0;
    const absLean = Math.abs(leanNorm);
    if (absLean > LEAN_DEAD_ZONE) {
      const sign = leanNorm > 0 ? -1 : 1; // invert for mirror
      const magnitude = Math.min(absLean - LEAN_DEAD_ZONE, LEAN_MAX - LEAN_DEAD_ZONE);
      moveX = sign * (magnitude / (LEAN_MAX - LEAN_DEAD_ZONE));
    }

    // =========================================================
    // 2) HEAD TILT → ROTATION
    // =========================================================
    // Shoulder Y difference: in raw image, Y increases downward
    // If left shoulder Y > right shoulder Y → left shoulder is LOWER → head tilts LEFT
    // In mirrored display this looks like tilting RIGHT from player's view... wait:
    //
    // MediaPipe front camera: LEFT_SHOULDER(11) is the person's LEFT shoulder.
    // Person tilts head to THEIR left → their left shoulder drops → lS.y increases.
    // In mirrored display, the player sees their left side on screen-left.
    // So: lS.y > rS.y → player tilting to their left → rotate_ccw (left rotation)
    //     rS.y > lS.y → player tilting to their right → rotate_cw (right rotation)

    const tiltDiff = (lS.y - rS.y) / shoulderWidth; // positive = left shoulder lower = tilt left
    const tiltingLeft = tiltDiff > TILT_ENTER;
    const tiltingRight = tiltDiff < -TILT_ENTER;
    const tiltNeutralLeft = tiltDiff < TILT_EXIT;
    const tiltNeutralRight = tiltDiff > -TILT_EXIT;

    let command: GestureCommand = 'none';

    // Tilt left → rotate CCW
    if (tiltingLeft && this.tiltLeftArmed && now > this.tiltLeftCooldownEnd) {
      command = 'rotate_ccw';
      this.tiltLeftArmed = false;
      this.tiltLeftCooldownEnd = now + TILT_COOLDOWN;
    }
    if (tiltNeutralLeft) {
      this.tiltLeftArmed = true;
    }

    // Tilt right → rotate CW
    if (command === 'none' && tiltingRight && this.tiltRightArmed && now > this.tiltRightCooldownEnd) {
      command = 'rotate_cw';
      this.tiltRightArmed = false;
      this.tiltRightCooldownEnd = now + TILT_COOLDOWN;
    }
    if (tiltNeutralRight) {
      this.tiltRightArmed = true;
    }

    // =========================================================
    // 3) NOD → SOFT DROP (accelerate)
    // =========================================================
    // Track nose position relative to shoulder midpoint
    const noseRelY = nose.y - shoulderMidY; // positive = nose below shoulders

    // Initialize baseline (nose is normally slightly above shoulders)
    if (this.noseBaselineY < 0) {
      this.noseBaselineY = noseRelY;
    } else {
      // Slowly adapt baseline
      this.noseBaselineY += 0.003 * (noseRelY - this.noseBaselineY);
    }

    const nodAmount = (noseRelY - this.noseBaselineY) / torsoHeight;
    const softDrop = nodAmount > NOD_THRESHOLD;

    // =========================================================
    // 4) HARD DROP → both wrists above nose
    // =========================================================
    const lAboveNose = nose.y - lW.y;
    const rAboveNose = nose.y - rW.y;
    const bothUp =
      lAboveNose > HARD_DROP_THRESHOLD * torsoHeight &&
      rAboveNose > HARD_DROP_THRESHOLD * torsoHeight;

    if (bothUp && this.hardDropArmed && now - this.lastHardDropTime > HARD_DROP_COOLDOWN) {
      command = 'hard_drop';
      this.hardDropArmed = false;
      this.lastHardDropTime = now;
    }
    if (!bothUp) {
      this.hardDropArmed = true;
    }

    // =========================================================
    const activeGestures: ActiveGestures = {
      leftArmRaised: lW.y < lS.y - torsoHeight * 0.1,
      rightArmRaised: rW.y < rS.y - torsoHeight * 0.1,
      hardDrop: bothUp,
      softDrop,
      movingLeft: moveX < -0.05,
      movingRight: moveX > 0.05,
      tiltLeft: tiltingLeft,
      tiltRight: tiltingRight,
    };

    return {
      command,
      moveX,
      softDrop,
      confidence: nose.visibility ?? 0,
      timestamp: now,
      landmarks: lm,
      activeGestures,
    };
  }

  private emptyResult(lm: Landmark[], now: number): PoseResult {
    return {
      command: 'none',
      moveX: 0,
      softDrop: false,
      confidence: 0,
      timestamp: now,
      landmarks: lm,
      activeGestures: {
        leftArmRaised: false,
        rightArmRaised: false,
        hardDrop: false,
        softDrop: false,
        movingLeft: false,
        movingRight: false,
        tiltLeft: false,
        tiltRight: false,
      },
    };
  }
}
