export type PieceType = 'I' | 'O' | 'T' | 'S' | 'Z' | 'J' | 'L';
export type ShapeMatrix = number[][];
export type Board = (string | null)[][];
export type GameStatus = 'idle' | 'playing' | 'paused' | 'gameover';

export interface PieceDefinition {
  type: PieceType;
  color: string;
  rotations: ShapeMatrix[];
}

export interface ActivePiece {
  type: PieceType;
  rotation: number;
  col: number;
  row: number;
}

export interface GameState {
  board: Board;
  activePiece: ActivePiece | null;
  nextPieceType: PieceType;
  score: number;
  level: number;
  linesCleared: number;
  gameStatus: GameStatus;
  dropInterval: number;
}

export interface TickResult {
  locked: boolean;
  linesCleared: number;
  gameOver: boolean;
}

export type GestureCommand = 'rotate_left' | 'rotate_right' | 'hard_drop' | 'soft_drop' | 'none';

export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseResult {
  command: GestureCommand;
  /** Lean direction: negative = lean left, positive = lean right, 0 = center. Range roughly -1 to 1 */
  leanX: number;
  confidence: number;
  timestamp: number;
  /** Raw landmarks for skeleton visualization */
  landmarks: Landmark[];
  /** Which gestures are currently active (for visual feedback) */
  activeGestures: {
    leftArmRaised: boolean;
    rightArmRaised: boolean;
    hardDrop: boolean;
    softDrop: boolean;
    leanDirection: 'left' | 'right' | 'center';
  };
}
