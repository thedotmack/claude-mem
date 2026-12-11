
import express, { Request, Response } from 'express';
import { openSync, fstatSync, readSync, closeSync, existsSync, writeFileSync, watch, type FSWatcher } from 'fs';
import { basename, join } from 'path';
import { logger } from '../../../../utils/logger.js';
import { ensurePrivateDir, paths } from '../../../../shared/paths.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';

export function readLastLines(filePath: string, lineCount: number): { lines: string; totalEstimate: number } {
  const fd = openSync(filePath, 'r');
  try {
    const stat = fstatSync(fd);
    const fileSize = stat.size;

    if (fileSize === 0) {
      return { lines: '', totalEstimate: 0 };
    }

    const INITIAL_CHUNK_SIZE = 64 * 1024; 
    const MAX_READ_SIZE = 10 * 1024 * 1024; 

    let readSize = Math.min(INITIAL_CHUNK_SIZE, fileSize);
    let content = '';
    let newlineCount = 0;

    while (readSize <= fileSize && readSize <= MAX_READ_SIZE) {
      const startPosition = Math.max(0, fileSize - readSize);
      const bytesToRead = fileSize - startPosition;
      const buffer = Buffer.alloc(bytesToRead);
      readSync(fd, buffer, 0, bytesToRead, startPosition);
      content = buffer.toString('utf-8');

      newlineCount = 0;
      for (let i = 0; i < content.length; i++) {
        if (content[i] === '\n') newlineCount++;
      }

      // A trailing newline terminates the last line; it is not the boundary
      // before the first requested line when the chunk starts mid-line.
      const requiredNewlines = lineCount + (content.endsWith('\n') ? 1 : 0);
      if (newlineCount >= requiredNewlines || startPosition === 0 || readSize === MAX_READ_SIZE) {
        break;
      }

      readSize = Math.min(readSize * 2, fileSize, MAX_READ_SIZE);
    }

    const allLines = content.split('\n');
    if (allLines.length > 0 && allLines[allLines.length - 1] === '') {
      allLines.pop();
    }

    const startIndex = Math.max(0, allLines.length - lineCount);
    const resultLines = allLines.slice(startIndex);

    let totalEstimate: number;
    if (fileSize <= readSize) {
      totalEstimate = allLines.length;
    } else {
      const avgLineBytes = readSize / Math.max(newlineCount, 1);
      totalEstimate = Math.round(fileSize / avgLineBytes);
    }

    return {
      lines: resultLines.join('\n'),
      totalEstimate,
    };
  } finally {
    closeSync(fd);
  }
}

export class LogsRoutes extends BaseRouteHandler {
  constructor(private readonly publicViewerUrl = '') {
    super();
  }

  // Same directory the logger writes to (src/utils/logger.ts).
  private getLogFilePath(): string {
    const date = new Date().toISOString().split('T')[0];
    return join(paths.logsDir(), `claude-mem-${date}.log`);
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/logs', this.handleGetLogs.bind(this));
    app.get('/api/logs/events', this.handleLogEvents);
    app.post('/api/logs/clear', this.handleClearLogs.bind(this));
  }

  private handleGetLogs = this.wrapHandler((req: Request, res: Response): void => {
    // Read guard, like the other worker reads: a page other than the viewer's
    // own must not read the log file (absolute path + content). CORS admits any
    // http://localhost:* page, so without this a co-resident page reads both.
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Logs are only available to the worker\'s own viewer' });
      return;
    }
    const rawLines = req.query.lines;
    const requestedLines = rawLines === undefined ? 1000
      : typeof rawLines === 'string' && /^\d+$/.test(rawLines) ? Number(rawLines) : NaN;
    if (!Number.isSafeInteger(requestedLines) || requestedLines < 0) {
      this.badRequest(res, 'lines must be a nonnegative safe integer');
      return;
    }

    const logFilePath = this.getLogFilePath();

    if (!existsSync(logFilePath)) {
      res.json({
        logs: '',
        path: logFilePath,
        exists: false
      });
      return;
    }

    const maxLines = Math.min(requestedLines, 10000); 

    const { lines: recentLines, totalEstimate } = readLastLines(logFilePath, maxLines);
    const returnedLines = recentLines === '' ? 0 : recentLines.split('\n').length;

    res.json({
      logs: recentLines,
      path: logFilePath,
      exists: true,
      totalLines: totalEstimate,
      returnedLines,
    });
  });

  // Send invalidations, not log contents. The viewer reads the same guarded
  // snapshot endpoint on connection/reconnection and after actual changes.
  private handleLogEvents = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: 'Logs are only available to the worker\'s own viewer' });
      return;
    }
    const directory = paths.logsDir();
    ensurePrivateDir(directory);
    let watcher: FSWatcher | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let rollover: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let closed = false;
    const clientSocket = req.socket;
    const close = () => {
      if (closed) return;
      closed = true;
      res.off('close', close);
      res.off('error', close);
      clientSocket.off('close', close);
      watcher?.close();
      clearTimeout(pending);
      clearTimeout(rollover);
      clearInterval(heartbeat);
    };
    const send = (message: string) => {
      if (closed) return;
      // Do not queue indefinitely behind a slow or disconnected viewer.
      if (res.destroyed || res.writableEnded || !res.write(message)) {
        close();
        res.end();
      }
    };
    const changed = () => {
      if (closed || pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        send('event: changed\ndata: {}\n\n');
      }, 250);
      pending.unref?.();
    };
    const scheduleRollover = () => {
      const next = new Date();
      next.setUTCHours(24, 0, 0, 0);
      rollover = setTimeout(() => {
        if (closed) return;
        changed();
        scheduleRollover();
      }, Math.max(1, next.getTime() - Date.now()));
      rollover.unref?.();
    };
    // Watch the directory, not the current file's inode: creation, truncation,
    // replacement and UTC rollover must all be visible. Subscribe before open.
    watcher = watch(directory, { persistent: false }, (_event, filename) => {
      if (!filename || filename.toString() === basename(this.getLogFilePath())) changed();
    });
    watcher.on('error', () => { close(); res.end(); });
    // Bun may report disconnects on the socket rather than the response.
    res.on('close', close);
    res.on('error', close);
    clientSocket.on('close', close);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    send('retry: 1000\n\n');
    if (closed) return;
    scheduleRollover();
    // Transport keepalive only; no filesystem or HTTP reads.
    heartbeat = setInterval(() => send(': heartbeat\n\n'), 15000);
    heartbeat.unref?.();
  });

  private handleClearLogs = this.wrapHandler((req: Request, res: Response): void => {
    // Clearing logs is a destructive local action, so other localhost pages
    // may not trigger it (same rule as memory/save and the DELETE guard).
    // Origin-less clients (CLI, curl, the viewer's own origin) keep working.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Log clears from a different localhost origin are not allowed' });
      return;
    }
    const logFilePath = this.getLogFilePath();

    if (!existsSync(logFilePath)) {
      res.json({
        success: true,
        message: 'Log file does not exist',
        path: logFilePath
      });
      return;
    }

    writeFileSync(logFilePath, '', 'utf-8');

    logger.info('SYSTEM', 'Log file cleared via UI', { path: logFilePath });

    res.json({
      success: true,
      message: 'Log file cleared',
      path: logFilePath
    });
  });
}
