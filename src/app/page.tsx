'use client';

import dynamic from 'next/dynamic';

const TetrisGame = dynamic(
  () => import('@/components/tetris-game').then((m) => m.TetrisGame),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center h-screen bg-black">
        <div className="text-center">
          <h1 className="text-3xl font-bold text-white font-mono mb-4">MOTION TETRIS</h1>
          <p className="text-gray-500 font-mono text-sm animate-pulse">Loading...</p>
        </div>
      </div>
    ),
  }
);

export default function Home() {
  return <TetrisGame />;
}
