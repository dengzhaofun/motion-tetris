'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TetrisEngine } from '@/game/tetris-engine';
import { GameRenderer } from '@/game/renderer';
import { PoseController } from '@/game/pose-controller';
import type { Landmark, PoseResult } from '@/game/types';

type Screen = 'start' | 'playing' | 'paused' | 'gameover';

// Lean-to-movement speed mapping
const MOVE_INTERVAL_MIN = 80;   // ms at max lean
const MOVE_INTERVAL_MAX = 300;  // ms at edge of dead zone

export function TetrisGame() {
  const [screen, setScreen] = useState<Screen>('start');
  const [finalScore, setFinalScore] = useState(0);
  const [cameraReady, setCameraReady] = useState(false);
  const [poseReady, setPoseReady] = useState(false);
  const [loadingMsg, setLoadingMsg] = useState('');

  const videoRef = useRef<HTMLVideoElement>(null);
  const cameraCanvasRef = useRef<HTMLCanvasElement>(null);
  const gameCanvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const engineRef = useRef<TetrisEngine | null>(null);
  const rendererRef = useRef<GameRenderer | null>(null);
  const poseRef = useRef<PoseController | null>(null);
  const animFrameRef = useRef(0);
  const lastTickRef = useRef(0);
  const startTimeRef = useRef(0);
  const renderFpsRef = useRef(0);
  const mediapipeFpsRef = useRef(0);
  const renderFrameTimes = useRef<number[]>([]);
  const screenRef = useRef<Screen>('start');

  // Lean movement state
  const lastMoveTimeRef = useRef(0);
  const currentLeanRef = useRef(0);

  // Store latest landmarks + gestures for rendering
  const landmarksRef = useRef<Landmark[]>([]);
  const gesturesRef = useRef<PoseResult['activeGestures'] | undefined>(undefined);

  // Soft drop state
  const softDropActiveRef = useRef(false);

  useEffect(() => {
    screenRef.current = screen;
  }, [screen]);

  const handlePoseResult = useCallback((result: PoseResult) => {
    const engine = engineRef.current;
    if (!engine) return;

    // Always store landmarks for skeleton rendering
    landmarksRef.current = result.landmarks;
    gesturesRef.current = result.activeGestures;

    if (screenRef.current !== 'playing') return;

    // Store lean for the game loop to process movement at intervals
    currentLeanRef.current = result.leanX;

    // Handle discrete commands
    switch (result.command) {
      case 'rotate_left':
        engine.rotateCounterClockwise();
        break;
      case 'rotate_right':
        engine.rotateClockwise();
        break;
      case 'hard_drop':
        engine.hardDrop();
        break;
    }

    // Track soft drop state
    softDropActiveRef.current = result.command === 'soft_drop';
  }, []);

  const handleFpsUpdate = useCallback((fps: number) => {
    mediapipeFpsRef.current = fps;
  }, []);

  // Initialize camera and pose detection
  useEffect(() => {
    let mounted = true;

    async function init() {
      const video = videoRef.current;
      const cameraCanvas = cameraCanvasRef.current;
      const gameCanvas = gameCanvasRef.current;
      if (!video || !cameraCanvas || !gameCanvas) return;

      engineRef.current = new TetrisEngine();

      setLoadingMsg('Requesting camera access...');
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
        });
        if (!mounted) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        video.srcObject = stream;
        await video.play();
      } catch {
        setLoadingMsg('Camera access denied. Use keyboard controls (arrows + space).');
        if (!mounted) return;
        setCameraReady(false);
        initCanvases(cameraCanvas, gameCanvas);
        return;
      }

      if (!mounted) return;
      setCameraReady(true);
      initCanvases(cameraCanvas, gameCanvas);

      setLoadingMsg('Loading pose detection model...');
      try {
        const pose = new PoseController(video, {
          onPoseResult: handlePoseResult,
          onFpsUpdate: handleFpsUpdate,
        });
        await pose.initialize();
        if (!mounted) {
          pose.destroy();
          return;
        }
        poseRef.current = pose;
        pose.start();
        setPoseReady(true);
        setLoadingMsg('');
      } catch {
        if (!mounted) return;
        setLoadingMsg('Pose detection failed to load. Use keyboard controls.');
      }
    }

    function initCanvases(cameraCanvas: HTMLCanvasElement, gameCanvas: HTMLCanvasElement) {
      const w = window.innerWidth;
      const h = window.innerHeight;
      cameraCanvas.width = w;
      cameraCanvas.height = h;
      gameCanvas.width = w;
      gameCanvas.height = h;

      const renderer = new GameRenderer({
        cameraCanvas,
        gameCanvas,
        videoElement: videoRef.current!,
      });
      renderer.resize(w, h);
      rendererRef.current = renderer;
    }

    init();

    return () => {
      mounted = false;
      poseRef.current?.destroy();
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
      const video = videoRef.current;
      if (video?.srcObject) {
        (video.srcObject as MediaStream).getTracks().forEach((t) => t.stop());
      }
    };
  }, [handlePoseResult, handleFpsUpdate]);

  // Game loop
  useEffect(() => {
    function gameLoop(now: number) {
      animFrameRef.current = requestAnimationFrame(gameLoop);

      const engine = engineRef.current;
      const renderer = rendererRef.current;
      if (!engine || !renderer) return;

      // Track render FPS
      renderFrameTimes.current.push(now);
      while (renderFrameTimes.current.length > 0 && now - renderFrameTimes.current[0] > 1000) {
        renderFrameTimes.current.shift();
      }
      renderFpsRef.current = renderFrameTimes.current.length;

      const state = engine.getState();

      if (state.gameStatus === 'playing') {
        // --- Lean-based horizontal movement ---
        const lean = currentLeanRef.current;
        if (Math.abs(lean) > 0.01) {
          // Calculate move interval based on lean magnitude
          const t = Math.min(Math.abs(lean), 1);
          const moveInterval = MOVE_INTERVAL_MAX - t * (MOVE_INTERVAL_MAX - MOVE_INTERVAL_MIN);

          if (now - lastMoveTimeRef.current >= moveInterval) {
            // Camera is mirrored, so lean direction is inverted
            if (lean > 0) {
              engine.moveLeft();
            } else {
              engine.moveRight();
            }
            lastMoveTimeRef.current = now;
          }
        }

        // --- Soft drop: reduce tick interval ---
        const effectiveInterval = softDropActiveRef.current
          ? Math.min(state.dropInterval, 60)
          : state.dropInterval;

        if (now - lastTickRef.current >= effectiveInterval) {
          const result = engine.tick();
          lastTickRef.current = now;

          if (result.gameOver) {
            setFinalScore(engine.getState().score);
            setScreen('gameover');
          }
        }
      }

      // Render with skeleton data
      const elapsed = state.gameStatus === 'playing' ? now - startTimeRef.current : 0;
      const ghostRow = engine.getGhostPieceRow();
      renderer.renderFrame(
        state,
        ghostRow,
        { render: renderFpsRef.current, mediapipe: mediapipeFpsRef.current },
        elapsed,
        landmarksRef.current.length > 0 ? landmarksRef.current : undefined,
        gesturesRef.current
      );
    }

    animFrameRef.current = requestAnimationFrame(gameLoop);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, []);

  // Handle resize
  useEffect(() => {
    function handleResize() {
      const cameraCanvas = cameraCanvasRef.current;
      const gameCanvas = gameCanvasRef.current;
      if (!cameraCanvas || !gameCanvas) return;

      const w = window.innerWidth;
      const h = window.innerHeight;
      cameraCanvas.width = w;
      cameraCanvas.height = h;
      gameCanvas.width = w;
      gameCanvas.height = h;
      rendererRef.current?.resize(w, h);
    }

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Keyboard controls
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const engine = engineRef.current;
      if (!engine) return;

      const state = engine.getState();

      if (e.key === 'p' || e.key === 'P') {
        if (state.gameStatus === 'playing') {
          engine.pauseGame();
          setScreen('paused');
        } else if (state.gameStatus === 'paused') {
          engine.resumeGame();
          setScreen('playing');
        }
        return;
      }

      if (state.gameStatus !== 'playing') return;

      switch (e.key) {
        case 'ArrowLeft':
          engine.moveLeft();
          break;
        case 'ArrowRight':
          engine.moveRight();
          break;
        case 'ArrowDown':
          engine.moveDown();
          break;
        case 'ArrowUp':
          engine.rotateClockwise();
          break;
        case ' ':
          e.preventDefault();
          engine.hardDrop();
          break;
        case 'z':
        case 'Z':
          engine.rotateCounterClockwise();
          break;
      }
    }

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const startGame = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.startGame();
    poseRef.current?.recalibrate();
    lastTickRef.current = performance.now();
    startTimeRef.current = performance.now();
    lastMoveTimeRef.current = 0;
    softDropActiveRef.current = false;
    setScreen('playing');
  }, []);

  const pauseGame = useCallback(() => {
    engineRef.current?.pauseGame();
    setScreen('paused');
  }, []);

  const resumeGame = useCallback(() => {
    engineRef.current?.resumeGame();
    setScreen('playing');
  }, []);

  const restartGame = useCallback(() => {
    startGame();
  }, [startGame]);

  return (
    <div ref={containerRef} className="relative w-screen h-screen overflow-hidden bg-black">
      <video
        ref={videoRef}
        className="hidden"
        autoPlay
        playsInline
        muted
      />

      <canvas
        ref={cameraCanvasRef}
        className="absolute inset-0 w-full h-full"
        style={{ zIndex: 0 }}
      />

      <canvas
        ref={gameCanvasRef}
        className="absolute inset-0 w-full h-full"
        style={{ zIndex: 1 }}
      />

      <div className="absolute inset-0" style={{ zIndex: 2 }}>
        {/* Start Screen */}
        {screen === 'start' && (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="bg-black/80 rounded-2xl p-10 text-center backdrop-blur-sm border border-white/10 max-w-md">
              <h1 className="text-5xl font-bold text-white mb-2 font-mono tracking-wider">
                MOTION TETRIS
              </h1>
              <p className="text-gray-400 mb-8 font-mono text-sm">
                Control with your body movements
              </p>

              {loadingMsg && (
                <p className="text-yellow-400 mb-4 font-mono text-xs animate-pulse">
                  {loadingMsg}
                </p>
              )}

              <div className="flex gap-2 justify-center mb-6">
                {cameraReady && (
                  <span className="text-xs font-mono px-2 py-1 rounded bg-green-900/50 text-green-400 border border-green-800">
                    CAMERA OK
                  </span>
                )}
                {poseReady && (
                  <span className="text-xs font-mono px-2 py-1 rounded bg-green-900/50 text-green-400 border border-green-800">
                    POSE OK
                  </span>
                )}
              </div>

              <button
                onClick={startGame}
                className="px-10 py-4 bg-cyan-500 hover:bg-cyan-400 text-black font-bold font-mono text-xl rounded-lg transition-colors"
              >
                START GAME
              </button>

              <div className="mt-8 text-left text-xs font-mono text-gray-500 space-y-1">
                <p className="text-gray-400 mb-1">BODY CONTROLS (seated OK):</p>
                <p>Lean left/right = Move piece</p>
                <p>Raise left hand = Rotate left</p>
                <p>Raise right hand = Rotate right</p>
                <p>Both hands above head = Hard drop</p>
                <p>Both hands push down = Accelerate</p>
                <p className="text-gray-600 mt-2">Keyboard: Arrows + Space + Z + P(pause)</p>
              </div>
            </div>
          </div>
        )}

        {/* Paused Screen */}
        {screen === 'paused' && (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="bg-black/80 rounded-2xl p-10 text-center backdrop-blur-sm border border-white/10">
              <h2 className="text-4xl font-bold text-yellow-400 mb-6 font-mono">PAUSED</h2>
              <div className="flex gap-4">
                <button
                  onClick={resumeGame}
                  className="px-8 py-3 bg-cyan-500 hover:bg-cyan-400 text-black font-bold font-mono rounded-lg transition-colors"
                >
                  RESUME
                </button>
                <button
                  onClick={restartGame}
                  className="px-8 py-3 bg-gray-700 hover:bg-gray-600 text-white font-bold font-mono rounded-lg transition-colors"
                >
                  RESTART
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Game Over Screen */}
        {screen === 'gameover' && (
          <div className="flex flex-col items-center justify-center h-full">
            <div className="bg-black/80 rounded-2xl p-10 text-center backdrop-blur-sm border border-white/10">
              <h2 className="text-4xl font-bold text-red-500 mb-4 font-mono">GAME OVER</h2>
              <p className="text-2xl text-white font-mono mb-6">
                SCORE: <span className="text-cyan-400">{finalScore}</span>
              </p>
              <button
                onClick={restartGame}
                className="px-10 py-4 bg-cyan-500 hover:bg-cyan-400 text-black font-bold font-mono text-xl rounded-lg transition-colors"
              >
                PLAY AGAIN
              </button>
            </div>
          </div>
        )}

        {/* Fallback Controls (during gameplay) */}
        {screen === 'playing' && (
          <>
            <button
              onClick={pauseGame}
              className="absolute top-4 left-1/2 -translate-x-1/2 px-4 py-1.5 bg-black/50 hover:bg-black/70 text-white font-mono text-xs rounded border border-white/20 transition-colors"
            >
              PAUSE (P)
            </button>

            <div className="absolute bottom-6 left-1/2 -translate-x-1/2 flex gap-4">
              <button
                onPointerDown={() => engineRef.current?.rotateCounterClockwise()}
                className="px-6 py-3 bg-black/60 hover:bg-black/80 text-white font-mono text-sm rounded-lg border border-white/20 active:bg-white/20 transition-colors select-none"
              >
                (ROT_L)
              </button>
              <button
                onPointerDown={() => engineRef.current?.hardDrop()}
                className="px-6 py-3 bg-black/60 hover:bg-black/80 text-white font-mono text-sm rounded-lg border border-white/20 active:bg-white/20 transition-colors select-none"
              >
                (DROP)
              </button>
              <button
                onPointerDown={() => engineRef.current?.rotateClockwise()}
                className="px-6 py-3 bg-black/60 hover:bg-black/80 text-white font-mono text-sm rounded-lg border border-white/20 active:bg-white/20 transition-colors select-none"
              >
                (ROT_R)
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
