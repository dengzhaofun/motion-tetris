import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { GestureCommand, Landmark, PoseResult } from './types';

interface PoseControllerOptions {
  onPoseResult: (result: PoseResult) => void;
  onFpsUpdate: (fps: number) => void;
}

// MediaPipe pose landmark indices
const NOSE = 0;
const LEFT_SHOULDER = 11;
const RIGHT_SHOULDER = 12;
const LEFT_ELBOW = 13;
const RIGHT_ELBOW = 14;
const LEFT_WRIST = 15;
const RIGHT_WRIST = 16;
const LEFT_HIP = 23;
const RIGHT_HIP = 24;

// --- Gesture thresholds (tuned for seated play) ---

// Rotation: wrist must be this far above shoulder (normalized Y, lower = higher on screen)
const RAISE_THRESHOLD = 0.08;
const ROTATION_COOLDOWN = 400; // ms

// Hard drop: both wrists above nose level
const HARD_DROP_THRESHOLD = 0.03; // wrists above nose Y by this amount
const HARD_DROP_COOLDOWN = 1000;

// Soft drop: both wrists significantly below hips
const SOFT_DROP_THRESHOLD = 0.08;

// Lean: shoulder midpoint offset from calibrated center
const LEAN_DEAD_ZONE = 0.03; // ignore small movements
const LEAN_MAX = 0.12; // full lean = this offset from center

// Movement timing
const MOVE_INTERVAL_MIN = 80;   // ms at max lean
const MOVE_INTERVAL_MAX = 250;  // ms at edge of dead zone

export class PoseController {
  private poseLandmarker: PoseLandmarker | null = null;
  private video: HTMLVideoElement;
  private animFrameId = 0;
  private running = false;

  // Calibration: center X of shoulders at rest
  private centerX = 0.5;
  private calibrated = false;
  private calibrationFrames: number[] = [];

  // Rotation state
  private leftRaised = false;
  private rightRaised = false;
  private leftCooldownEnd = 0;
  private rightCooldownEnd = 0;

  // Hard drop
  private lastHardDropTime = 0;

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

  /** Reset calibration (call when game restarts) */
  recalibrate(): void {
    this.calibrated = false;
    this.calibrationFrames = [];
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
        const landmarks = result.landmarks[0] as Landmark[];
        const poseResult = this.processLandmarks(landmarks, now);
        this.options.onPoseResult(poseResult);
      }

      this.frameTimes.push(now);
      while (this.frameTimes.length > 0 && now - this.frameTimes[0] > 1000) {
        this.frameTimes.shift();
      }
      this.options.onFpsUpdate(this.frameTimes.length);
    }

    this.animFrameId = requestAnimationFrame(this.detect);
  };

  private processLandmarks(landmarks: Landmark[], now: number): PoseResult {
    const nose = landmarks[NOSE];
    const lShoulder = landmarks[LEFT_SHOULDER];
    const rShoulder = landmarks[RIGHT_SHOULDER];
    const lWrist = landmarks[LEFT_WRIST];
    const rWrist = landmarks[RIGHT_WRIST];
    const lHip = landmarks[LEFT_HIP];
    const rHip = landmarks[RIGHT_HIP];

    // --- Calibration: average first 30 frames to find center ---
    const shoulderMidX = (lShoulder.x + rShoulder.x) / 2;
    if (!this.calibrated) {
      this.calibrationFrames.push(shoulderMidX);
      if (this.calibrationFrames.length >= 30) {
        this.centerX = this.calibrationFrames.reduce((a, b) => a + b, 0) / this.calibrationFrames.length;
        this.calibrated = true;
      } else {
        this.centerX = shoulderMidX;
      }
    }

    // --- Lean detection (for left/right movement) ---
    const leanOffset = shoulderMidX - this.centerX; // positive = lean right in camera space
    let leanX = 0;
    let leanDirection: 'left' | 'right' | 'center' = 'center';

    if (Math.abs(leanOffset) > LEAN_DEAD_ZONE) {
      // Normalize lean to -1..1 range
      const sign = leanOffset > 0 ? 1 : -1;
      const magnitude = Math.min(Math.abs(leanOffset) - LEAN_DEAD_ZONE, LEAN_MAX - LEAN_DEAD_ZONE);
      leanX = sign * (magnitude / (LEAN_MAX - LEAN_DEAD_ZONE));
      leanDirection = leanOffset > 0 ? 'right' : 'left';
    }

    // --- Rotation: hand raised above shoulder ---
    let command: GestureCommand = 'none';

    const leftAboveShoulder = lShoulder.y - lWrist.y > RAISE_THRESHOLD;
    const rightAboveShoulder = rShoulder.y - rWrist.y > RAISE_THRESHOLD;

    // Left arm rotation
    if (leftAboveShoulder && !this.leftRaised && now > this.leftCooldownEnd) {
      command = 'rotate_left';
      this.leftRaised = true;
      this.leftCooldownEnd = now + ROTATION_COOLDOWN;
    }
    if (!leftAboveShoulder) {
      this.leftRaised = false;
    }

    // Right arm rotation (only if left didn't fire)
    if (command === 'none') {
      if (rightAboveShoulder && !this.rightRaised && now > this.rightCooldownEnd) {
        command = 'rotate_right';
        this.rightRaised = true;
        this.rightCooldownEnd = now + ROTATION_COOLDOWN;
      }
      if (!rightAboveShoulder) {
        this.rightRaised = false;
      }
    }

    // --- Hard drop: both wrists above nose ---
    const bothAboveNose =
      (nose.y - lWrist.y > HARD_DROP_THRESHOLD) &&
      (nose.y - rWrist.y > HARD_DROP_THRESHOLD);

    if (bothAboveNose && now - this.lastHardDropTime > HARD_DROP_COOLDOWN) {
      command = 'hard_drop';
      this.lastHardDropTime = now;
    }

    // --- Soft drop: both wrists pushed below hips ---
    const hipMidY = (lHip.y + rHip.y) / 2;
    const bothBelowHips =
      (lWrist.y - hipMidY > SOFT_DROP_THRESHOLD) &&
      (rWrist.y - hipMidY > SOFT_DROP_THRESHOLD);

    if (command === 'none' && bothBelowHips) {
      command = 'soft_drop';
    }

    return {
      command,
      leanX,
      confidence: nose.visibility ?? 0,
      timestamp: now,
      landmarks,
      activeGestures: {
        leftArmRaised: leftAboveShoulder,
        rightArmRaised: rightAboveShoulder,
        hardDrop: bothAboveNose,
        softDrop: bothBelowHips,
        leanDirection,
      },
    };
  }
}
