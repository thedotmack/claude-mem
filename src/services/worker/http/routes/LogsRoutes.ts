
import express, { Request, Response } from 'express';
import { openSync, fstatSync, readSync, closeSync, existsSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { logger } from '../../../../utils/logger.js';
import { paths } from '../../../../shared/paths.js';
import { LogFileWatch } from './LogFileWatch.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';

export function readLastLines(filePath: string, lineCount: number): { lines: string; totalEstimate: number } {
  const fd = openSync(filePath, 'r');
  try {
    let fileSize = fstatSync(fd).size;
    let retried = false;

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
      let filled = 0;
      while (filled < bytesToRead) {
        const n = readSync(fd, buffer, filled, bytesToRead - filled, startPosition + filled);
        if (n === 0) break;
        filled += n;
      }
      // Clearing the log can move EOF before this window. Locate the new tail
      // once, then decode only the bytes actually read even if it shrinks again.
      if (filled < bytesToRead && !retried) {
        retried = true;
        fileSize = fstatSync(fd).size;
        readSize = Math.min(readSize, fileSize);
        continue;
      }
      content = buffer.toString('utf-8', 0, filled);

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
  private logWatch: LogFileWatch | null = null;
  private logClients = new Set<Response>();
  private pendingClients = new Set<Response>();
  private closed = false;

  getClientCount(): number { return this.logClients.size; }

  close(): void {
    this.closed = true;
    this.logWatch?.close();
    this.logWatch = null;
    for (const client of this.logClients) client.end();
    this.logClients.clear();
    this.pendingClients.clear();
  }

  // Do not use the general SSE broadcaster here: its diagnostic log writes
  // would themselves generate log events. Keep these invalidations data-free.
  private notifyLogClients(): void {
    for (const client of this.logClients) this.notifyLogClient(client);
  }

  private notifyLogClient(client: Response): void {
    if (this.pendingClients.has(client) || client.destroyed || client.writableEnded) return;
    try {
      if (!client.write('data: changed\n\n')) {
        this.pendingClients.add(client);
        client.once('drain', () => {
          this.pendingClients.delete(client);
          if (this.logClients.has(client)) client.end(); // reconnect and catch up
        });
      }
    } catch { client.destroy(); }
  }

  private handleLogEvents = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, this.publicViewerUrl))) {
      res.status(403).json({ error: "Logs are only available to the worker's own viewer" });
      return;
    }
    if (this.closed) { res.status(503).json({ error: 'Log subscription unavailable' }); return; }
    if (!this.logWatch) {
      const watch = new LogFileWatch(dirname(this.getLogFilePath()), () => this.notifyLogClients(), () => {
        this.logWatch = null;
        for (const client of this.logClients) client.end();
      });
      try { watch.start(); }
      catch { watch.close(); res.status(503).json({ error: 'Log subscription unavailable' }); return; }
      this.logWatch = watch;
    }
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    this.logClients.add(res);
    const socket = res.socket;
    const cleanup = () => {
      this.logClients.delete(res);
      this.pendingClients.delete(res);
      res.off('close', cleanup);
      socket?.off('close', cleanup);
      if (!this.logClients.size) { this.logWatch?.close(); this.logWatch = null; }
    };
    res.on('close', cleanup);
    socket?.on('close', cleanup);
    res.on('error', () => { cleanup(); res.destroy(); });
    // Subscribe before catch-up so a write cannot fall between them.
    this.notifyLogClient(res);
  });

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
