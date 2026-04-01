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

export type GestureCommand = 'rotate_cw' | 'rotate_ccw' | 'hard_drop' | 'squat_drop' | 'none';

export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface PoseResult {
  command: GestureCommand;
  /** Horizontal movement: -1 (full left) to +1 (full right), 0 = center */
  moveX: number;
  confidence: number;
  timestamp: number;
  landmarks: Landmark[];
  /** Hand landmarks from GestureRecognizer (21 points per hand, up to 2 hands) */
  handLandmarks: Landmark[][];
  activeGestures: ActiveGestures;
}

export interface ActiveGestures {
  movingLeft: boolean;
  movingRight: boolean;
  leftSwing: boolean;
  rightSwing: boolean;
  squatting: boolean;
  fists: boolean;
  hardDrop: boolean;
}
