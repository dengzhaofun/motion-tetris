import type { ActivePiece, Board, GameState, TickResult } from './types';
import {
  COLS,
  ROWS,
  PIECE_DEFINITIONS,
  WALL_KICKS,
  I_WALL_KICKS,
  getRandomPieceType,
} from './pieces';

const LINE_SCORES = [0, 40, 100, 300, 1200];

export class TetrisEngine {
  private state: GameState;

  constructor() {
    this.state = this.createInitialState();
  }

  private createInitialState(): GameState {
    return {
      board: this.createEmptyBoard(),
      activePiece: null,
      nextPieceType: getRandomPieceType(),
      score: 0,
      level: 0,
      linesCleared: 0,
      gameStatus: 'idle',
      dropInterval: 1000,
    };
  }

  private createEmptyBoard(): Board {
    return Array.from({ length: ROWS }, () => Array(COLS).fill(null));
  }

  getState(): Readonly<GameState> {
    return this.state;
  }

  startGame(): void {
    this.state = this.createInitialState();
    this.state.gameStatus = 'playing';
    this.spawnPiece();
  }

  pauseGame(): void {
    if (this.state.gameStatus === 'playing') {
      this.state.gameStatus = 'paused';
    }
  }

  resumeGame(): void {
    if (this.state.gameStatus === 'paused') {
      this.state.gameStatus = 'playing';
    }
  }

  resetGame(): void {
    this.state = this.createInitialState();
  }

  private spawnPiece(): void {
    const type = this.state.nextPieceType;
    const def = PIECE_DEFINITIONS[type];
    const shape = def.rotations[0];
    const col = Math.floor((COLS - shape[0].length) / 2);

    const piece: ActivePiece = { type, rotation: 0, col, row: 0 };

    if (this.checkCollision(piece)) {
      this.state.gameStatus = 'gameover';
      this.state.activePiece = null;
      return;
    }

    this.state.activePiece = piece;
    this.state.nextPieceType = getRandomPieceType();
  }

  private checkCollision(piece: ActivePiece): boolean {
    const shape = PIECE_DEFINITIONS[piece.type].rotations[piece.rotation];
    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        const boardRow = piece.row + r;
        const boardCol = piece.col + c;
        if (boardCol < 0 || boardCol >= COLS || boardRow >= ROWS) return true;
        if (boardRow < 0) continue;
        if (this.state.board[boardRow][boardCol] !== null) return true;
      }
    }
    return false;
  }

  private lockPiece(): void {
    const piece = this.state.activePiece;
    if (!piece) return;
    const def = PIECE_DEFINITIONS[piece.type];
    const shape = def.rotations[piece.rotation];
    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (!shape[r][c]) continue;
        const boardRow = piece.row + r;
        const boardCol = piece.col + c;
        if (boardRow >= 0 && boardRow < ROWS && boardCol >= 0 && boardCol < COLS) {
          this.state.board[boardRow][boardCol] = def.color;
        }
      }
    }
    this.state.activePiece = null;
  }

  private clearLines(): number {
    let cleared = 0;
    for (let r = ROWS - 1; r >= 0; r--) {
      if (this.state.board[r].every((cell) => cell !== null)) {
        this.state.board.splice(r, 1);
        this.state.board.unshift(Array(COLS).fill(null));
        cleared++;
        r++; // re-check this row since rows shifted down
      }
    }
    return cleared;
  }

  private updateScore(linesCleared: number): void {
    if (linesCleared > 0) {
      this.state.score += LINE_SCORES[linesCleared] * (this.state.level + 1);
      this.state.linesCleared += linesCleared;
      this.state.level = Math.floor(this.state.linesCleared / 10);
      this.state.dropInterval = Math.max(100, 1000 - this.state.level * 80);
    }
  }

  moveLeft(): boolean {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') return false;
    const moved = { ...this.state.activePiece, col: this.state.activePiece.col - 1 };
    if (!this.checkCollision(moved)) {
      this.state.activePiece = moved;
      return true;
    }
    return false;
  }

  moveRight(): boolean {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') return false;
    const moved = { ...this.state.activePiece, col: this.state.activePiece.col + 1 };
    if (!this.checkCollision(moved)) {
      this.state.activePiece = moved;
      return true;
    }
    return false;
  }

  moveDown(): boolean {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') return false;
    const moved = { ...this.state.activePiece, row: this.state.activePiece.row + 1 };
    if (!this.checkCollision(moved)) {
      this.state.activePiece = moved;
      return true;
    }
    return false;
  }

  hardDrop(): void {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') return;
    while (this.moveDown()) {
      // keep dropping
    }
    this.lockPiece();
    const lines = this.clearLines();
    this.updateScore(lines);
    this.spawnPiece();
  }

  rotateClockwise(): boolean {
    return this.tryRotate(1);
  }

  rotateCounterClockwise(): boolean {
    return this.tryRotate(-1);
  }

  private tryRotate(direction: 1 | -1): boolean {
    const piece = this.state.activePiece;
    if (!piece || this.state.gameStatus !== 'playing') return false;

    const fromRotation = piece.rotation;
    const toRotation = ((piece.rotation + direction) % 4 + 4) % 4;
    const rotated: ActivePiece = { ...piece, rotation: toRotation };

    // Try basic rotation first
    if (!this.checkCollision(rotated)) {
      this.state.activePiece = rotated;
      return true;
    }

    // Try wall kicks
    const kickTable = piece.type === 'I' ? I_WALL_KICKS : WALL_KICKS;
    const key = `${fromRotation}>${toRotation}`;
    const kicks = kickTable[key];
    if (!kicks) return false;

    for (const [dx, dy] of kicks) {
      const kicked: ActivePiece = { ...rotated, col: rotated.col + dx, row: rotated.row - dy };
      if (!this.checkCollision(kicked)) {
        this.state.activePiece = kicked;
        return true;
      }
    }

    return false;
  }

  movePieceToColumn(targetCol: number): void {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') return;

    const shape = PIECE_DEFINITIONS[this.state.activePiece.type].rotations[this.state.activePiece.rotation];
    const shapeWidth = shape[0].length;

    // Find leftmost filled column in shape
    let minFilledCol = shapeWidth;
    let maxFilledCol = 0;
    for (let r = 0; r < shape.length; r++) {
      for (let c = 0; c < shape[r].length; c++) {
        if (shape[r][c]) {
          minFilledCol = Math.min(minFilledCol, c);
          maxFilledCol = Math.max(maxFilledCol, c);
        }
      }
    }
    const filledWidth = maxFilledCol - minFilledCol + 1;
    const currentCenter = this.state.activePiece.col + minFilledCol + filledWidth / 2;
    const targetCenter = targetCol;

    const diff = targetCenter - currentCenter;
    const steps = Math.abs(Math.round(diff));
    const dir = diff > 0 ? 1 : -1;

    for (let i = 0; i < steps; i++) {
      if (dir > 0) {
        if (!this.moveRight()) break;
      } else {
        if (!this.moveLeft()) break;
      }
    }
  }

  getGhostPieceRow(): number {
    const piece = this.state.activePiece;
    if (!piece) return 0;

    let ghostRow = piece.row;
    while (true) {
      const test: ActivePiece = { ...piece, row: ghostRow + 1 };
      if (this.checkCollision(test)) break;
      ghostRow++;
    }
    return ghostRow;
  }

  tick(): TickResult {
    if (!this.state.activePiece || this.state.gameStatus !== 'playing') {
      return { locked: false, linesCleared: 0, gameOver: false };
    }

    const moved = { ...this.state.activePiece, row: this.state.activePiece.row + 1 };
    if (!this.checkCollision(moved)) {
      this.state.activePiece = moved;
      return { locked: false, linesCleared: 0, gameOver: false };
    }

    // Can't move down, lock the piece
    this.lockPiece();
    const lines = this.clearLines();
    this.updateScore(lines);
    this.spawnPiece();

    return {
      locked: true,
      linesCleared: lines,
      gameOver: (this.state as GameState).gameStatus === 'gameover',
    };
  }
}
