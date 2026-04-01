import type { ActiveGestures, ActivePiece, Board, GameState, Landmark, PieceType } from './types';
import { COLS, ROWS, PIECE_DEFINITIONS } from './pieces';

interface RendererConfig {
  cameraCanvas: HTMLCanvasElement;
  gameCanvas: HTMLCanvasElement;
  videoElement: HTMLVideoElement;
}

interface GridLayout {
  cellSize: number;
  gridX: number;
  gridY: number;
  gridW: number;
  gridH: number;
}

// MediaPipe pose skeleton connections (pairs of landmark indices)
const SKELETON_CONNECTIONS: [number, number][] = [
  // Torso
  [11, 12], // shoulders
  [11, 23], [12, 24], // shoulder to hip
  [23, 24], // hips
  // Left arm
  [11, 13], [13, 15],
  // Right arm
  [12, 14], [14, 16],
  // Left leg
  [23, 25], [25, 27],
  // Right leg
  [24, 26], [26, 28],
];

// Key landmarks to draw as dots
const KEY_LANDMARKS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

// Hand skeleton connections (21 landmarks per hand)
const HAND_CONNECTIONS: [number, number][] = [
  // Thumb
  [0, 1], [1, 2], [2, 3], [3, 4],
  // Index
  [0, 5], [5, 6], [6, 7], [7, 8],
  // Middle
  [0, 9], [9, 10], [10, 11], [11, 12],
  // Ring
  [0, 13], [13, 14], [14, 15], [15, 16],
  // Pinky
  [0, 17], [17, 18], [18, 19], [19, 20],
  // Palm
  [5, 9], [9, 13], [13, 17],
];

export class GameRenderer {
  private camCtx: CanvasRenderingContext2D;
  private ctx: CanvasRenderingContext2D;
  private video: HTMLVideoElement;
  private width = 0;
  private height = 0;
  private layout: GridLayout = { cellSize: 0, gridX: 0, gridY: 0, gridW: 0, gridH: 0 };

  constructor(config: RendererConfig) {
    this.camCtx = config.cameraCanvas.getContext('2d')!;
    this.ctx = config.gameCanvas.getContext('2d')!;
    this.video = config.videoElement;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.calculateLayout();
  }

  private calculateLayout(): void {
    const cellSize = Math.floor(
      Math.min((this.width * 0.4) / COLS, (this.height * 0.85) / ROWS)
    );
    const gridW = cellSize * COLS;
    const gridH = cellSize * ROWS;
    const gridX = Math.floor((this.width - gridW) / 2);
    const gridY = Math.floor((this.height - gridH) / 2);
    this.layout = { cellSize, gridX, gridY, gridW, gridH };
  }

  renderFrame(
    state: GameState,
    ghostRow: number,
    fps: { render: number; mediapipe: number },
    elapsed: number,
    landmarks?: Landmark[],
    activeGestures?: ActiveGestures,
    handLandmarks?: Landmark[][]
  ): void {
    this.renderCameraFeed();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    // Draw skeleton on top of camera, under the grid
    if (landmarks && landmarks.length > 0) {
      this.renderSkeleton(landmarks, activeGestures);
    }
    // Draw hand skeletons (fingers)
    if (handLandmarks && handLandmarks.length > 0) {
      this.renderHandSkeletons(handLandmarks, activeGestures);
    }

    this.renderGridBackground();
    this.renderGridLines();
    this.renderBoard(state.board);

    if (state.activePiece) {
      this.renderGhostPiece(state.activePiece, ghostRow);
      this.renderActivePiece(state.activePiece);
    }

    this.renderEdgeIndicators();
    this.renderScorePanel(state.score, state.level, state.linesCleared);
    this.renderNextPiece(state.nextPieceType);
    this.renderControlsLegend(activeGestures);
    this.renderTimer(elapsed);
    this.renderFpsCounters(fps.render, fps.mediapipe);

    // Active gesture indicator
    if (activeGestures) {
      this.renderGestureIndicator(activeGestures);
    }
  }

  private renderCameraFeed(): void {
    const ctx = this.camCtx;
    ctx.save();
    ctx.translate(this.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(this.video, 0, 0, this.width, this.height);
    ctx.restore();
  }

  private renderSkeleton(landmarks: Landmark[], gestures?: ActiveGestures): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;

    // Mirror X to match the mirrored camera feed
    const lx = (lm: Landmark) => (1 - lm.x) * w;
    const ly = (lm: Landmark) => lm.y * h;

    // Draw connections
    ctx.lineWidth = 3;
    for (const [i, j] of SKELETON_CONNECTIONS) {
      if (i >= landmarks.length || j >= landmarks.length) continue;
      const a = landmarks[i];
      const b = landmarks[j];
      if ((a.visibility ?? 0) < 0.3 || (b.visibility ?? 0) < 0.3) continue;

      // Color based on body part and active gestures
      let color = 'rgba(0, 255, 200, 0.7)'; // default teal
      if (gestures) {
        // Left arm glows yellow on swing
        if ((i === 11 && j === 13) || (i === 13 && j === 15)) {
          color = gestures.leftSwing ? 'rgba(255, 255, 0, 0.9)' : 'rgba(0, 255, 200, 0.7)';
        }
        // Right arm glows yellow on swing
        if ((i === 12 && j === 14) || (i === 14 && j === 16)) {
          color = gestures.rightSwing ? 'rgba(255, 255, 0, 0.9)' : 'rgba(0, 255, 200, 0.7)';
        }
        // Legs glow orange on squat
        if ((i === 23 && j === 25) || (i === 25 && j === 27) || (i === 24 && j === 26) || (i === 26 && j === 28)) {
          color = gestures.squatting ? 'rgba(255, 170, 0, 0.9)' : 'rgba(0, 255, 200, 0.7)';
        }
        // Torso glows cyan when stepping
        if ((i === 11 && j === 12) || (i === 23 && j === 24)) {
          if (gestures.movingLeft || gestures.movingRight) {
            color = 'rgba(0, 255, 255, 0.9)';
          }
        }
      }

      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(lx(a), ly(a));
      ctx.lineTo(lx(b), ly(b));
      ctx.stroke();
    }

    // Draw key landmark dots
    for (const idx of KEY_LANDMARKS) {
      if (idx >= landmarks.length) continue;
      const lm = landmarks[idx];
      if ((lm.visibility ?? 0) < 0.3) continue;

      const x = lx(lm);
      const y = ly(lm);

      // Determine dot color based on gesture state
      let dotColor = '#00FFC8';
      let dotSize = 5;

      if (gestures) {
        // Wrists glow yellow on arm swing
        if (idx === 15 && gestures.leftSwing) {
          dotColor = '#FFFF00';
          dotSize = 8;
        }
        if (idx === 16 && gestures.rightSwing) {
          dotColor = '#FFFF00';
          dotSize = 8;
        }
        // Both wrists glow red for fist/hard drop
        if ((idx === 15 || idx === 16) && (gestures.fists || gestures.hardDrop)) {
          dotColor = '#FF4444';
          dotSize = 10;
        }
        // Shoulders glow orange on squat
        if ((idx === 11 || idx === 12) && gestures.squatting) {
          dotColor = '#FFAA00';
          dotSize = 8;
        }
      }

      ctx.fillStyle = dotColor;
      ctx.beginPath();
      ctx.arc(x, y, dotSize, 0, Math.PI * 2);
      ctx.fill();

      // Outer glow
      ctx.strokeStyle = dotColor;
      ctx.lineWidth = 1.5;
      ctx.globalAlpha = 0.4;
      ctx.beginPath();
      ctx.arc(x, y, dotSize + 3, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
  }

  private renderHandSkeletons(hands: Landmark[][], gestures?: ActiveGestures): void {
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const lx = (pt: Landmark) => (1 - pt.x) * w; // mirror X
    const ly = (pt: Landmark) => pt.y * h;
    const isFist = gestures?.fists;

    for (const hand of hands) {
      if (hand.length < 21) continue;

      // Draw connections
      ctx.lineWidth = 2;
      ctx.strokeStyle = isFist ? 'rgba(255, 68, 68, 0.9)' : 'rgba(255, 200, 0, 0.7)';
      for (const [i, j] of HAND_CONNECTIONS) {
        if (i >= hand.length || j >= hand.length) continue;
        ctx.beginPath();
        ctx.moveTo(lx(hand[i]), ly(hand[i]));
        ctx.lineTo(lx(hand[j]), ly(hand[j]));
        ctx.stroke();
      }

      // Draw finger-tip dots (indices 4, 8, 12, 16, 20)
      const tipColor = isFist ? '#FF4444' : '#FFD700';
      for (const idx of [0, 4, 8, 12, 16, 20]) {
        if (idx >= hand.length) continue;
        ctx.fillStyle = tipColor;
        ctx.beginPath();
        ctx.arc(lx(hand[idx]), ly(hand[idx]), isFist ? 5 : 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  private renderGestureIndicator(gestures: ActiveGestures): void {
    const ctx = this.ctx;
    const cx = this.width / 2;
    const topY = 60;

    let label = '';
    let color = '#FFFFFF';

    if (gestures.hardDrop || gestures.fists) {
      label = 'HARD DROP! / 快速下落!';
      color = '#FF4444';
    } else if (gestures.squatting) {
      label = 'SQUAT! ACCELERATE / 下蹲加速!';
      color = '#FFAA00';
    } else if (gestures.leftSwing) {
      label = 'LEFT SWING / 左手挥动 - 左旋转';
      color = '#FFFF00';
    } else if (gestures.rightSwing) {
      label = 'RIGHT SWING / 右手挥动 - 右旋转';
      color = '#FFFF00';
    } else if (gestures.movingLeft) {
      label = 'STEP LEFT / 左跨步';
      color = '#00FFFF';
    } else if (gestures.movingRight) {
      label = 'STEP RIGHT / 右跨步';
      color = '#00FFFF';
    }

    if (label) {
      this.setTextStyle(16, color);
      ctx.textAlign = 'center';
      ctx.fillText(label, cx, topY);
      ctx.textAlign = 'left';
      this.resetShadow();
    }
  }

  private renderGridBackground(): void {
    const { gridX, gridY, gridW, gridH } = this.layout;
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.75)';
    ctx.fillRect(gridX, gridY, gridW, gridH);
  }

  private renderGridLines(): void {
    const { cellSize, gridX, gridY, gridW, gridH } = this.layout;
    const ctx = this.ctx;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.lineWidth = 0.5;

    for (let c = 0; c <= COLS; c++) {
      const x = gridX + c * cellSize;
      ctx.beginPath();
      ctx.moveTo(x, gridY);
      ctx.lineTo(x, gridY + gridH);
      ctx.stroke();
    }
    for (let r = 0; r <= ROWS; r++) {
      const y = gridY + r * cellSize;
      ctx.beginPath();
      ctx.moveTo(gridX, y);
      ctx.lineTo(gridX + gridW, y);
      ctx.stroke();
    }
  }

  private renderBoard(board: Board): void {
    const { cellSize, gridX, gridY } = this.layout;

    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const color = board[r][c];
        if (!color) continue;
        const x = gridX + c * cellSize;
        const y = gridY + r * cellSize;
        this.drawCell(x, y, cellSize, color, 0.9);
      }
    }
  }

  private renderActivePiece(piece: ActivePiece): void {
    const { cellSize, gridX, gridY } = this.layout;
    const def = PIECE_DEFINITIONS[piece.type];
    const shape = def.rotations[piece.rotation];

    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        const boardRow = piece.row + r;
        const boardCol = piece.col + c;
        if (boardRow < 0) continue;
        const x = gridX + boardCol * cellSize;
        const y = gridY + boardRow * cellSize;
        this.drawCell(x, y, cellSize, def.color, 1.0);
      }
    }
  }

  private renderGhostPiece(piece: ActivePiece, ghostRow: number): void {
    const { cellSize, gridX, gridY } = this.layout;
    const def = PIECE_DEFINITIONS[piece.type];
    const shape = def.rotations[piece.rotation];
    const ctx = this.ctx;

    ctx.globalAlpha = 0.25;
    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        const boardRow = ghostRow + r;
        const boardCol = piece.col + c;
        if (boardRow < 0) continue;
        const x = gridX + boardCol * cellSize;
        const y = gridY + boardRow * cellSize;
        ctx.strokeStyle = def.color;
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(x + 1, y + 1, cellSize - 2, cellSize - 2);
      }
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  private drawCell(x: number, y: number, size: number, color: string, brightness: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = color;
    ctx.globalAlpha = brightness;
    ctx.fillRect(x + 1, y + 1, size - 2, size - 2);

    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(x + 1, y + 1, size - 2, 2);
    ctx.fillRect(x + 1, y + 1, 2, size - 2);

    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.fillRect(x + 1, y + size - 3, size - 2, 2);
    ctx.fillRect(x + size - 3, y + 1, 2, size - 2);

    ctx.globalAlpha = 1;
  }

  private renderEdgeIndicators(): void {
    const { cellSize, gridX, gridY, gridH } = this.layout;
    const ctx = this.ctx;
    const arrowSize = 6;

    ctx.fillStyle = 'rgba(255, 200, 0, 0.5)';

    for (let r = 0; r < ROWS; r += 2) {
      const y = gridY + r * cellSize + cellSize / 2;
      ctx.beginPath();
      ctx.moveTo(gridX - 2, y);
      ctx.lineTo(gridX - 2 - arrowSize, y - arrowSize / 2);
      ctx.lineTo(gridX - 2 - arrowSize, y + arrowSize / 2);
      ctx.fill();
    }

    const rightX = gridX + COLS * cellSize;
    for (let r = 0; r < ROWS; r += 2) {
      const y = gridY + r * cellSize + cellSize / 2;
      ctx.beginPath();
      ctx.moveTo(rightX + 2, y);
      ctx.lineTo(rightX + 2 + arrowSize, y - arrowSize / 2);
      ctx.lineTo(rightX + 2 + arrowSize, y + arrowSize / 2);
      ctx.fill();
    }

    for (let c = 0; c < COLS; c++) {
      const x = gridX + c * cellSize + cellSize / 2;
      const bottomY = gridY + gridH;
      ctx.beginPath();
      ctx.moveTo(x, bottomY + 2);
      ctx.lineTo(x - arrowSize / 2, bottomY + 2 + arrowSize);
      ctx.lineTo(x + arrowSize / 2, bottomY + 2 + arrowSize);
      ctx.fill();
    }
  }

  private renderPanel(x: number, y: number, w: number, h: number): void {
    const ctx = this.ctx;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.15)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  private setTextStyle(size: number, color = '#FFFFFF'): void {
    const ctx = this.ctx;
    ctx.font = `bold ${size}px monospace`;
    ctx.fillStyle = color;
    ctx.shadowColor = 'rgba(0,0,0,0.8)';
    ctx.shadowBlur = 4;
    ctx.textBaseline = 'top';
  }

  private resetShadow(): void {
    this.ctx.shadowColor = 'transparent';
    this.ctx.shadowBlur = 0;
  }

  private renderScorePanel(score: number, level: number, lines: number): void {
    const ctx = this.ctx;
    const px = 16;
    const py = 16;
    this.renderPanel(px, py, 160, 90);

    this.setTextStyle(16, '#00FF00');
    ctx.fillText('SCORE:', px + 12, py + 10);
    this.setTextStyle(22, '#FFFFFF');
    ctx.fillText(`${score}`, px + 12, py + 30);
    this.setTextStyle(12, '#AAAAAA');
    ctx.fillText(`LEVEL: ${level}  LINES: ${lines}`, px + 12, py + 60);
    this.resetShadow();
  }

  renderNextPiece(pieceType: PieceType): void {
    const ctx = this.ctx;
    const panelW = 120;
    const panelH = 120;
    const px = this.width - panelW - 16;
    const py = 16;
    this.renderPanel(px, py, panelW, panelH);

    this.setTextStyle(14, '#00FFFF');
    ctx.fillText('NEXT', px + 12, py + 10);
    this.resetShadow();

    const def = PIECE_DEFINITIONS[pieceType];
    const shape = def.rotations[0];
    const previewCellSize = 20;
    const shapeW = shape[0].length * previewCellSize;
    const shapeH = shape.length * previewCellSize;
    const offsetX = px + (panelW - shapeW) / 2;
    const offsetY = py + 35 + (panelH - 35 - shapeH) / 2;

    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        this.drawCell(
          offsetX + c * previewCellSize,
          offsetY + r * previewCellSize,
          previewCellSize,
          def.color,
          1
        );
      }
    }
  }

  private renderControlsLegend(gestures?: ActiveGestures): void {
    const ctx = this.ctx;
    const px = 16;
    const py = this.height - 200;
    this.renderPanel(px, py, 240, 180);

    this.setTextStyle(11, '#FFD700');
    ctx.fillText('BODY CONTROLS / 体感操作', px + 12, py + 10);

    const items = [
      { en: 'STEP L/R', zh: '左右跨步', label: 'MOVE/移动', active: gestures?.movingLeft || gestures?.movingRight },
      { en: 'L-ARM SWING', zh: '左手上挥', label: 'ROT_L/左转', active: gestures?.leftSwing },
      { en: 'R-ARM SWING', zh: '右手上挥', label: 'ROT_R/右转', active: gestures?.rightSwing },
      { en: 'SQUAT', zh: '下蹲', label: 'FAST/加速', active: gestures?.squatting },
      { en: 'DOUBLE FIST', zh: '双手握拳', label: 'DROP/下落', active: gestures?.fists || gestures?.hardDrop },
    ];

    items.forEach((item, i) => {
      const y = py + 32 + i * 28;
      if (item.active) {
        this.setTextStyle(10, '#FFFF00');
      } else {
        this.setTextStyle(10, '#888888');
      }
      ctx.fillText(`${item.en}  ${item.label}`, px + 12, y);
      this.setTextStyle(8, item.active ? '#CCCC00' : '#555555');
      ctx.fillText(item.zh, px + 12, y + 12);
    });

    this.resetShadow();
  }

  private renderTimer(elapsed: number): void {
    const ctx = this.ctx;
    const minutes = Math.floor(elapsed / 60000);
    const seconds = Math.floor((elapsed % 60000) / 1000);
    const timeStr = `${minutes}:${seconds.toString().padStart(2, '0')}`;

    this.setTextStyle(28, '#FFFFFF');
    ctx.fillText(timeStr, 28, this.height - 38);
    this.resetShadow();
  }

  private renderFpsCounters(renderFps: number, mpFps: number): void {
    const ctx = this.ctx;

    this.setTextStyle(11, '#AAAAAA');
    ctx.textAlign = 'right';
    ctx.fillText(`RENDER ${Math.round(renderFps)}`, this.width - 20, this.height - 50);
    ctx.fillText(`MEDIAPIPE ${Math.round(mpFps)}`, this.width - 20, this.height - 32);
    ctx.textAlign = 'left';
    this.resetShadow();
  }
}
