import { analyze } from './analyze.ts';

export type WorkerReply = { progress: number } | { lines: ReturnType<typeof analyze> };

self.onmessage = ({ data }: MessageEvent<{ left: Float32Array; right: Float32Array }>) => {
  const reply = (message: WorkerReply) => self.postMessage(message);
  reply({ lines: analyze(data.left, data.right, progress => reply({ progress })) });
};
