import { serve } from "bun";
import AdmZip from "adm-zip";
import { spawn } from "child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "fs";
import { join } from "path";

// Configuration
const PORT = parseInt(process.env.PORT || "3000");
const MAX_PLAYLIST_SIZE = parseInt(process.env.MAX_PLAYLIST_SIZE || "100");
const CLEANUP_TIMEOUT = parseInt(process.env.CLEANUP_TIMEOUT || "3600000"); // 1 hour
const MAX_STORAGE_MB = parseInt(process.env.MAX_STORAGE_MB || "5000");
const DOWNLOADS_DIR = "/tmp/downloads";
const DEBUG_MODE = process.env.DEBUG_MODE === "true";
const MAX_DEBUG_LOG_LINES = 1000;

// Session state management
interface SessionState {
  status:
    | "pending"
    | "downloading"
    | "processing"
    | "complete"
    | "error"
    | "cancelled";
  progress: number;
  currentFile: string;
  totalFiles: number;
  downloadedFiles: number;
  error?: string;
  createdAt: number;
  zipPath?: string;
  debugLogs: string[];
  debugClients: Set<ReadableStreamDefaultController>;
  ytdlpProcess?: ReturnType<typeof spawn>;
}

const sessions = new Map<string, SessionState>();

// Helper functions
function generateSessionId(): string {
  return crypto.randomUUID();
}

function addDebugLog(session: SessionState, message: string): void {
  if (!DEBUG_MODE) return;

  const timestamp = new Date().toISOString();
  const logEntry = `[${timestamp}] ${message}`;

  session.debugLogs.push(logEntry);

  // Keep only last MAX_DEBUG_LOG_LINES
  if (session.debugLogs.length > MAX_DEBUG_LOG_LINES) {
    session.debugLogs = session.debugLogs.slice(-MAX_DEBUG_LOG_LINES);
  }

  // Send to all connected SSE clients
  session.debugClients.forEach((controller) => {
    try {
      controller.enqueue(`data: ${logEntry}\n\n`);
    } catch (e) {
      // Client disconnected, will be cleaned up
    }
  });
}

function validateYouTubeUrl(url: string): boolean {
  const patterns = [
    /^https?:\/\/(www\.)?youtube\.com\/playlist\?list=[\w-]+/,
    /^https?:\/\/(www\.)?youtube\.com\/watch\?v=[\w-]+&list=[\w-]+/,
  ];
  return patterns.some((pattern) => pattern.test(url));
}

function getDiskUsageMB(): number {
  try {
    const stats = statSync(DOWNLOADS_DIR);
    return stats.size / (1024 * 1024);
  } catch {
    return 0;
  }
}

function cleanupOldSessions(): void {
  const now = Date.now();
  for (const [sessionId, session] of sessions.entries()) {
    if (now - session.createdAt > CLEANUP_TIMEOUT) {
      cleanupSession(sessionId);
    }
  }
}

function cleanupSession(sessionId: string): void {
  const session = sessions.get(sessionId);

  // Delete ZIP file if it exists
  if (session?.zipPath && existsSync(session.zipPath)) {
    try {
      rmSync(session.zipPath, { force: true });
    } catch (error) {
      console.error(`Failed to delete ZIP file ${session.zipPath}:`, error);
    }
  }

  // Delete session directory
  const sessionDir = join(DOWNLOADS_DIR, sessionId);
  if (existsSync(sessionDir)) {
    rmSync(sessionDir, { recursive: true, force: true });
  }

  // Delete session JSON file if it exists
  const sessionJsonPath = join(DOWNLOADS_DIR, `${sessionId}.json`);
  if (existsSync(sessionJsonPath)) {
    try {
      rmSync(sessionJsonPath, { force: true });
    } catch (error) {
      console.error(
        `Failed to delete session JSON file ${sessionJsonPath}:`,
        error,
      );
    }
  }

  // Remove session from memory
  sessions.delete(sessionId);
}

// Session persistence functions
interface SessionStateJson {
  sessionId: string;
  status:
    | "pending"
    | "downloading"
    | "processing"
    | "complete"
    | "error"
    | "cancelled";
  progress: number;
  currentFile: string;
  totalFiles: number;
  downloadedFiles: number;
  error?: string;
  createdAt: number;
  zipPath?: string;
}

function saveSession(sessionId: string): void {
  const session = sessions.get(sessionId);
  if (!session) return;

  const sessionJson: SessionStateJson = {
    sessionId,
    status: session.status,
    progress: session.progress,
    currentFile: session.currentFile,
    totalFiles: session.totalFiles,
    downloadedFiles: session.downloadedFiles,
    error: session.error,
    createdAt: session.createdAt,
    zipPath: session.zipPath,
  };

  const sessionJsonPath = join(DOWNLOADS_DIR, `${sessionId}.json`);
  try {
    writeFileSync(sessionJsonPath, JSON.stringify(sessionJson, null, 2));
  } catch (error) {
    console.error(`Failed to save session JSON for ${sessionId}:`, error);
  }
}

function loadSession(sessionId: string): SessionState | null {
  const sessionJsonPath = join(DOWNLOADS_DIR, `${sessionId}.json`);
  if (!existsSync(sessionJsonPath)) return null;

  try {
    const data = readFileSync(sessionJsonPath, "utf-8");
    const sessionJson: SessionStateJson = JSON.parse(data);

    return {
      status: sessionJson.status,
      progress: sessionJson.progress,
      currentFile: sessionJson.currentFile,
      totalFiles: sessionJson.totalFiles,
      downloadedFiles: sessionJson.downloadedFiles,
      error: sessionJson.error,
      createdAt: sessionJson.createdAt,
      zipPath: sessionJson.zipPath,
      debugLogs: [],
      debugClients: new Set(),
      ytdlpProcess: undefined,
    };
  } catch (error) {
    console.error(`Failed to load session JSON for ${sessionId}:`, error);
    return null;
  }
}

function restoreSessions(): void {
  if (!existsSync(DOWNLOADS_DIR)) {
    mkdirSync(DOWNLOADS_DIR, { recursive: true });
    return;
  }

  try {
    const files = readdirSync(DOWNLOADS_DIR);
    const jsonFiles = files.filter((f) => f.endsWith(".json"));

    for (const jsonFile of jsonFiles) {
      const sessionId = jsonFile.replace(".json", "");
      const session = loadSession(sessionId);
      if (session) {
        sessions.set(sessionId, session);
        console.log(
          `Restored session: ${sessionId} (status: ${session.status})`,
        );
      }
    }
  } catch (error) {
    console.error("Failed to restore sessions:", error);
  }
}

function cleanupOldFiles(): void {
  if (!existsSync(DOWNLOADS_DIR)) return;

  const now = Date.now();
  try {
    const files = readdirSync(DOWNLOADS_DIR);

    for (const file of files) {
      const filePath = join(DOWNLOADS_DIR, file);
      try {
        const stats = statSync(filePath);
        const age = now - stats.mtimeMs;

        if (age > CLEANUP_TIMEOUT) {
          if (stats.isDirectory()) {
            rmSync(filePath, { recursive: true, force: true });
            console.log(`Cleaned up old directory: ${file}`);
          } else if (stats.isFile()) {
            rmSync(filePath, { force: true });
            console.log(`Cleaned up old file: ${file}`);
          }
        }
      } catch (error) {
        console.error(`Failed to process ${file}:`, error);
      }
    }
  } catch (error) {
    console.error("Failed to cleanup old files:", error);
  }
}

// yt-dlp download handler
async function downloadPlaylist(sessionId: string, url: string): Promise<void> {
  const session = sessions.get(sessionId);
  if (!session) return;

  session.status = "downloading";
  saveSession(sessionId);

  const sessionDir = join(DOWNLOADS_DIR, sessionId);
  mkdirSync(sessionDir, { recursive: true });

  const args = [
    "-x",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "0",
    "--embed-thumbnail",
    "--no-playlist",
    "--yes-playlist",
    "-o",
    "%(playlist_index)03d - %(title)s.%(ext)s",
    url,
  ];

  const ytdlp = spawn("yt-dlp", args, {
    cwd: sessionDir,
    stdio: ["ignore", "pipe", "pipe"],
  });

  // Store the process reference for cancellation
  session.ytdlpProcess = ytdlp;

  let totalFiles = 0;
  let downloadedFiles = 0;
  let currentFileProgress = 0;

  ytdlp.stdout.on("data", (data) => {
    const output = data.toString();

    // Store debug log if enabled
    addDebugLog(session, `stdout: ${output.trim()}`);

    // Try to extract progress information (per-file)
    const downloadMatch = output.match(/\[download\]\s+(\d+\.?\d*)%/);
    if (downloadMatch) {
      currentFileProgress = parseFloat(downloadMatch[1]);
    }

    // Try to extract current file name (matches .webm, .mp3, or any extension)
    const fileMatch = output.match(
      /\[download\]\s+Destination:\s+(.+\.(webm|mp3|m4a|opus))/,
    );
    if (fileMatch) {
      session.currentFile = fileMatch[1].split("/").pop() || fileMatch[1];
      downloadedFiles++;
      currentFileProgress = 0; // Reset for new file
    }

    // Try to extract total files from playlist (format: [youtube:tab] Playlist <name>: Downloading X items of Y)
    const playlistMatch = output.match(
      /\[youtube:tab\]\s+Playlist[^:]*:\s+Downloading\s+(\d+)\s+items\s+of\s+(\d+)/,
    );
    if (playlistMatch) {
      totalFiles = parseInt(playlistMatch[2]);
      session.totalFiles = totalFiles;
    }

    // Try to extract current item (format: [download] Downloading item X of Y)
    const itemMatch = output.match(
      /\[download\]\s+Downloading\s+item\s+(\d+)\s+of\s+(\d+)/,
    );
    if (itemMatch) {
      downloadedFiles = parseInt(itemMatch[1]) - 1; // -1 because we increment when file starts
      if (totalFiles === 0) {
        totalFiles = parseInt(itemMatch[2]);
        session.totalFiles = totalFiles;
      }
    }

    session.downloadedFiles = downloadedFiles;

    // Calculate overall playlist progress: (completed files + current file progress) / total files
    if (totalFiles > 0) {
      session.progress =
        ((downloadedFiles + currentFileProgress / 100) / totalFiles) * 100;
    } else {
      session.progress = currentFileProgress;
    }
  });

  ytdlp.stderr.on("data", (data) => {
    const error = data.toString();

    // Store debug log if enabled
    addDebugLog(session, `stderr: ${error.trim()}`);

    console.error(`yt-dlp stderr: ${error}`);

    // Check for specific error messages
    if (error.includes("ERROR:")) {
      session.error = error;
    }
  });

  ytdlp.on("close", async (code) => {
    // Clear the process reference
    session.ytdlpProcess = undefined;

    // If session was cancelled, don't proceed with ZIP creation
    if (session.status === "cancelled") {
      return;
    }

    if (code === 0) {
      session.status = "processing";
      session.progress = 100;
      saveSession(sessionId);

      // Create ZIP file
      try {
        const files = readdirSync(sessionDir).filter((f) => f.endsWith(".mp3"));
        if (files.length === 0) {
          session.status = "error";
          session.error = "No MP3 files were downloaded";
          saveSession(sessionId);
          return;
        }

        const zip = new AdmZip();
        files.forEach((file) => {
          const filePath = join(sessionDir, file);
          zip.addLocalFile(filePath);
        });

        const zipPath = join(DOWNLOADS_DIR, `${sessionId}.zip`);
        zip.writeZip(zipPath);

        session.zipPath = zipPath;
        session.status = "complete";
        saveSession(sessionId);

        // Schedule cleanup
        setTimeout(() => cleanupSession(sessionId), CLEANUP_TIMEOUT);
      } catch (error) {
        session.status = "error";
        session.error = `Failed to create ZIP: ${error}`;
        saveSession(sessionId);
      }
    } else {
      session.status = "error";
      session.error = `yt-dlp exited with code ${code}`;
      saveSession(sessionId);
    }
  });
}

function cancelDownload(sessionId: string): boolean {
  const session = sessions.get(sessionId);
  if (!session) return false;

  // Kill the yt-dlp process if it's running
  if (session.ytdlpProcess) {
    session.ytdlpProcess.kill();
    session.ytdlpProcess = undefined;
  }

  // Mark session as cancelled
  session.status = "cancelled";
  session.error = "Download was cancelled by user";
  saveSession(sessionId);

  // Clean up the session
  cleanupSession(sessionId);

  return true;
}

// Start cleanup interval
setInterval(cleanupOldFiles, 300000); // Check every 5 minutes

// Restore sessions from previous runs
restoreSessions();

// Start the server
const server = serve({
  port: PORT,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    const method = req.method;

    // Serve static files
    // Serve index.html for root path
    if (url.pathname === "/" && method === "GET") {
      const file = Bun.file("./frontend/index.html");
      return new Response(file, {
        headers: { "Content-Type": "text/html" },
      });
    }

    // Serve static assets
    if (url.pathname === "/style.css" && method === "GET") {
      const file = Bun.file("./frontend/style.css");
      return new Response(file, {
        headers: { "Content-Type": "text/css" },
      });
    }

    if (url.pathname === "/app.js" && method === "GET") {
      const file = Bun.file("./frontend/app.js");
      return new Response(file, {
        headers: { "Content-Type": "application/javascript" },
      });
    }

    // Health check endpoint
    if (url.pathname === "/health" && method === "GET") {
      return new Response(JSON.stringify({ status: "ok" }), {
        headers: { "Content-Type": "application/json" },
      });
    }

    // POST /api/download - Start playlist download
    if (method === "POST" && url.pathname === "/api/download") {
      try {
        const body = await req.json();
        const { url: playlistUrl } = body;

        if (!playlistUrl) {
          return new Response(JSON.stringify({ error: "URL is required" }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
        }

        if (!validateYouTubeUrl(playlistUrl)) {
          return new Response(
            JSON.stringify({ error: "Invalid YouTube playlist URL" }),
            {
              status: 400,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        // Check disk space
        const diskUsage = getDiskUsageMB();
        if (diskUsage > MAX_STORAGE_MB) {
          return new Response(
            JSON.stringify({
              error: "Server storage is full. Please try again later.",
            }),
            {
              status: 507,
              headers: { "Content-Type": "application/json" },
            },
          );
        }

        const sessionId = generateSessionId();
        sessions.set(sessionId, {
          status: "pending",
          progress: 0,
          currentFile: "",
          totalFiles: 0,
          downloadedFiles: 0,
          createdAt: Date.now(),
          debugLogs: [],
          debugClients: new Set(),
        });
        saveSession(sessionId);

        // Start download in background
        downloadPlaylist(sessionId, playlistUrl).catch((error) => {
          console.error(`Download error for session ${sessionId}:`, error);
          const session = sessions.get(sessionId);
          if (session) {
            session.status = "error";
            session.error = String(error);
            saveSession(sessionId);
          }
        });

        return new Response(JSON.stringify({ sessionId }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } catch (error) {
        return new Response(JSON.stringify({ error: "Invalid request body" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
    }

    // GET /api/progress/:sessionId - Get download progress
    if (method === "GET" && url.pathname.startsWith("/api/progress/")) {
      const sessionId = url.pathname.split("/").pop();
      if (!sessionId) {
        return new Response(
          JSON.stringify({ error: "Session ID is required" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      const session = sessions.get(sessionId);
      if (!session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      return new Response(
        JSON.stringify({
          progress: session.progress,
          status: session.status,
          currentFile: session.currentFile,
          totalFiles: session.totalFiles,
          downloadedFiles: session.downloadedFiles,
          error: session.error,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      );
    }

    // DELETE /api/download/:sessionId - Cancel download
    if (method === "DELETE" && url.pathname.startsWith("/api/download/")) {
      const sessionId = url.pathname.split("/")[3];
      if (!sessionId) {
        return new Response(
          JSON.stringify({ error: "Session ID is required" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      const session = sessions.get(sessionId);
      if (!session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (session.status !== "downloading" && session.status !== "pending") {
        return new Response(
          JSON.stringify({ error: "Cannot cancel download in current state" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      const cancelled = cancelDownload(sessionId);
      if (cancelled) {
        return new Response(JSON.stringify({ message: "Download cancelled" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      } else {
        return new Response(
          JSON.stringify({ error: "Failed to cancel download" }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    // GET /api/debug/:sessionId - SSE endpoint for debug logs
    if (method === "GET" && url.pathname.startsWith("/api/debug/")) {
      const sessionId = url.pathname.split("/").pop();
      if (!sessionId) {
        return new Response(
          JSON.stringify({ error: "Session ID is required" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      const session = sessions.get(sessionId);
      if (!session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (!DEBUG_MODE) {
        return new Response(
          JSON.stringify({ error: "Debug mode is disabled" }),
          {
            status: 403,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      // Return SSE stream
      const stream = new ReadableStream({
        start(controller) {
          session.debugClients.add(controller);

          // Send existing logs
          for (const log of session.debugLogs) {
            controller.enqueue(`data: ${log}\n\n`);
          }

          // Send initial message
          controller.enqueue(
            `data: [${new Date().toISOString()}] Debug stream connected\n\n`,
          );
        },
        cancel() {
          session.debugClients.delete(controller);
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
        },
      });
    }

    // GET /api/download/:sessionId/zip - Download ZIP file
    if (
      method === "GET" &&
      url.pathname.match(/^\/api\/download\/[^/]+\/zip$/)
    ) {
      const sessionId = url.pathname.split("/")[3];
      if (!sessionId) {
        return new Response(
          JSON.stringify({ error: "Session ID is required" }),
          {
            status: 400,
            headers: { "Content-Type": "application/json" },
          },
        );
      }

      const session = sessions.get(sessionId);
      if (!session) {
        return new Response(JSON.stringify({ error: "Session not found" }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (session.status !== "complete" || !session.zipPath) {
        return new Response(JSON.stringify({ error: "Download not ready" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }

      try {
        const zipFile = Bun.file(session.zipPath);
        return new Response(zipFile, {
          headers: {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="playlist-${sessionId}.zip"`,
          },
        });
      } catch (error) {
        return new Response(
          JSON.stringify({ error: "Failed to read ZIP file" }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
    }

    // 404 for unknown routes
    return new Response(JSON.stringify({ error: "Not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  },
});

console.log(`Server running on http://localhost:${PORT}`);
