import {
  FilesetResolver,
  PoseLandmarker,
  GestureRecognizer,
} from '@mediapipe/tasks-vision';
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
const LEFT_HIP = 23;
const RIGHT_HIP = 24;

// ============================================================
const EMA_ALPHA = 0.5;

// Body sidestep (L/R movement)
const STEP_DEAD_ZONE = 0.08;
const STEP_MAX = 0.25;
const CENTER_EMA_ALPHA = 0.003;

// Arm swing (rotation)
const SWING_RAISE = 0.12;
const SWING_RESET = 0.03;
const SWING_COOLDOWN = 500;

// Squat (edge-triggered burst drop)
const SQUAT_ENTER = 0.06;
const SQUAT_EXIT = 0.025;
const SQUAT_COOLDOWN = 600;

// Hard drop — fist via GestureRecognizer
const HARD_DROP_COOLDOWN = 1200;
// ============================================================

class LandmarkSmoother {
  private smoothed: Landmark[] = [];

  update(raw: Landmark[]): Landmark[] {
    if (this.smoothed.length !== raw.length) {
      this.smoothed = raw.map((lm) => ({ ...lm }));
      return this.smoothed;
    }
    for (let i = 0; i < raw.length; i++) {
      const s = this.smoothed[i];
      const r = raw[i];
      s.x += EMA_ALPHA * (r.x - s.x);
      s.y += EMA_ALPHA * (r.y - s.y);
      s.z += EMA_ALPHA * (r.z - s.z);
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
  private gestureRecognizer: GestureRecognizer | null = null;
  private video: HTMLVideoElement;
  private animFrameId = 0;
  private running = false;

  private smoother = new LandmarkSmoother();

  // Center calibration
  private centerX = -1;
  // Squat baseline
  private baselineShoulderY = -1;

  // Arm swing edge-trigger
  private leftSwingArmed = true;
  private rightSwingArmed = true;
  private leftSwingCooldownEnd = 0;
  private rightSwingCooldownEnd = 0;

  // Squat edge-trigger
  private squatArmed = true;
  private squatCooldownEnd = 0;

  // Fist hard drop
  private lastHardDropTime = 0;
  private fistDetected = false;
  private handLandmarksCache: Landmark[][] = [];

  // Separate timestamp tracker for GestureRecognizer (must be strictly increasing)
  private lastGestureTimestamp = 0;

  // Frame counter for alternating gesture detection
  private frameCount = 0;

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

    this.gestureRecognizer = await GestureRecognizer.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.4,
      minHandPresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
  }

  recalibrate(): void {
    this.smoother.reset();
    this.centerX = -1;
    this.baselineShoulderY = -1;
    this.leftSwingArmed = true;
    this.rightSwingArmed = true;
    this.squatArmed = true;
    this.fistDetected = false;
    this.handLandmarksCache = [];
    this.lastGestureTimestamp = 0;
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
    this.gestureRecognizer?.close();
    this.poseLandmarker = null;
    this.gestureRecognizer = null;
  }

  private detect = (): void => {
    if (!this.running) return;
    const now = performance.now();

    if (this.video.readyState >= 2) {
      // --- Pose detection every frame ---
      let landmarks: Landmark[] = [];
      if (this.poseLandmarker) {
        const poseResult = this.poseLandmarker.detectForVideo(this.video, now);
        if (poseResult.landmarks && poseResult.landmarks.length > 0) {
          landmarks = this.smoother.update(poseResult.landmarks[0] as Landmark[]);
        }
      }

      // --- Gesture recognition every 3rd frame ---
      if (this.gestureRecognizer && this.frameCount % 3 === 0) {
        // Ensure strictly increasing timestamp for GestureRecognizer
        const gestureTs = Math.max(now + 1, this.lastGestureTimestamp + 1);
        this.lastGestureTimestamp = gestureTs;

        try {
          const gr = this.gestureRecognizer.recognizeForVideo(this.video, gestureTs);
          this.fistDetected = this.checkFist(gr.gestures);
          // Store hand landmarks for rendering
          this.handLandmarksCache = this.extractHandLandmarks(gr.landmarks);
        } catch {
          // Timestamp or detection error — skip this frame
        }
      }
      this.frameCount++;

      if (landmarks.length > 0) {
        this.options.onPoseResult(this.processLandmarks(landmarks, now));
      }

      // FPS
      this.frameTimes.push(now);
      while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) {
        this.frameTimes.shift();
      }
      this.options.onFpsUpdate(this.frameTimes.length);
    }

    this.animFrameId = requestAnimationFrame(this.detect);
  };

  /** Check if any hand shows Closed_Fist */
  private checkFist(
    gestures: { categoryName: string; score: number }[][] | undefined
  ): boolean {
    if (!gestures || gestures.length === 0) return false;
    for (const handGestures of gestures) {
      if (
        handGestures.length > 0 &&
        handGestures[0].categoryName === 'Closed_Fist' &&
        handGestures[0].score > 0.5
      ) {
        return true;
      }
    }
    return false;
  }

  /** Extract hand landmarks into our Landmark format */
  private extractHandLandmarks(
    rawHands: { x: number; y: number; z: number }[][] | undefined
  ): Landmark[][] {
    if (!rawHands || rawHands.length === 0) return [];
    return rawHands.map((hand) =>
      hand.map((pt) => ({ x: pt.x, y: pt.y, z: pt.z, visibility: 1 }))
    );
  }

  private processLandmarks(lm: Landmark[], now: number): PoseResult {
    const nose = lm[NOSE];
    const lS = lm[LEFT_SHOULDER];
    const rS = lm[RIGHT_SHOULDER];
    const lW = lm[LEFT_WRIST];
    const rW = lm[RIGHT_WRIST];
    const lH = lm[LEFT_HIP];
    const rH = lm[RIGHT_HIP];

    const shoulderWidth = Math.abs(lS.x - rS.x);
    const shoulderMidX = (lS.x + rS.x) / 2;
    const shoulderMidY = (lS.y + rS.y) / 2;
    const torsoHeight = ((lH.y + rH.y) / 2) - shoulderMidY;

    if (shoulderWidth < 0.04 || torsoHeight < 0.04) {
      return this.emptyResult(lm, now);
    }

    // =========================================================
    // 1) SIDESTEP → L/R MOVEMENT
    // =========================================================
    if (this.centerX < 0) {
      this.centerX = shoulderMidX;
    } else {
      this.centerX += CENTER_EMA_ALPHA * (shoulderMidX - this.centerX);
    }

    const stepOffset = shoulderMidX - this.centerX;
    let moveX = 0;
    const absStep = Math.abs(stepOffset);
    if (absStep > STEP_DEAD_ZONE) {
      const sign = stepOffset > 0 ? -1 : 1; // invert for mirror
      const mag = Math.min(absStep - STEP_DEAD_ZONE, STEP_MAX - STEP_DEAD_ZONE);
      moveX = sign * (mag / (STEP_MAX - STEP_DEAD_ZONE));
    }

    // =========================================================
    // 2) ARM SWING → ROTATION
    // =========================================================
    let command: GestureCommand = 'none';

    const leftRaise = lS.y - lW.y;
    const rightRaise = rS.y - rW.y;
    const leftUp = leftRaise > SWING_RAISE * torsoHeight;
    const rightUp = rightRaise > SWING_RAISE * torsoHeight;
    const leftDown = leftRaise < SWING_RESET * torsoHeight;
    const rightDown = rightRaise < SWING_RESET * torsoHeight;

    if (leftUp && this.leftSwingArmed && now > this.leftSwingCooldownEnd) {
      command = 'rotate_ccw';
      this.leftSwingArmed = false;
      this.leftSwingCooldownEnd = now + SWING_COOLDOWN;
    }
    if (leftDown) this.leftSwingArmed = true;

    if (command === 'none' && rightUp && this.rightSwingArmed && now > this.rightSwingCooldownEnd) {
      command = 'rotate_cw';
      this.rightSwingArmed = false;
      this.rightSwingCooldownEnd = now + SWING_COOLDOWN;
    }
    if (rightDown) this.rightSwingArmed = true;

    // =========================================================
    // 3) SQUAT → EDGE-TRIGGERED BURST DROP
    // =========================================================
    if (this.baselineShoulderY < 0) {
      this.baselineShoulderY = shoulderMidY;
    } else {
      const squatAmountRaw = shoulderMidY - this.baselineShoulderY;
      if (squatAmountRaw < SQUAT_ENTER) {
        this.baselineShoulderY += 0.002 * (shoulderMidY - this.baselineShoulderY);
      }
    }

    const squatAmount = shoulderMidY - this.baselineShoulderY;
    const isSquatting = squatAmount > SQUAT_ENTER;
    const isStanding = squatAmount < SQUAT_EXIT;

    if (isSquatting && this.squatArmed && now > this.squatCooldownEnd && command === 'none') {
      command = 'squat_drop';
      this.squatArmed = false;
      this.squatCooldownEnd = now + SQUAT_COOLDOWN;
    }
    if (isStanding) {
      this.squatArmed = true;
    }

    // =========================================================
    // 4) FIST → HARD DROP
    // =========================================================
    if (this.fistDetected && now - this.lastHardDropTime > HARD_DROP_COOLDOWN && command === 'none') {
      command = 'hard_drop';
      this.lastHardDropTime = now;
    }

    // =========================================================
    const activeGestures: ActiveGestures = {
      movingLeft: moveX < -0.05,
      movingRight: moveX > 0.05,
      leftSwing: leftUp,
      rightSwing: rightUp,
      squatting: isSquatting,
      fists: this.fistDetected,
      hardDrop: command === 'hard_drop',
    };

    return {
      command,
      moveX,
      confidence: nose.visibility ?? 0,
      timestamp: now,
      landmarks: lm,
      handLandmarks: this.handLandmarksCache,
      activeGestures,
    };
  }

  private emptyResult(lm: Landmark[], now: number): PoseResult {
    return {
      command: 'none',
      moveX: 0,
      confidence: 0,
      timestamp: now,
      landmarks: lm,
      handLandmarks: this.handLandmarksCache,
      activeGestures: {
        movingLeft: false,
        movingRight: false,
        leftSwing: false,
        rightSwing: false,
        squatting: false,
        fists: false,
        hardDrop: false,
      },
    };
  }
}
