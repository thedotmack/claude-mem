import { Response } from 'express';
import { runThenExitWorkerProcess } from './exitWorkerProcess.js';

export function flushResponseThen(
  res: Response,
  payload: unknown,
  action: () => void | Promise<void>
): void {
  res.on('finish', () => void runThenExitWorkerProcess(action));
  res.json(payload);
}
