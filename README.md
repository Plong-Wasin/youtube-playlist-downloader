# YouTube Playlist Downloader

A simple web application for downloading YouTube playlists as MP3 files, automatically ordered by playlist sequence and bundled into a ZIP file. Designed for non-technical users with minimal clicks required.

## Features

- 🎵 Download entire YouTube playlists as MP3 files
- 📦 Automatic ZIP file creation for easy transfer
- 🔄 Real-time download progress tracking
- 📁 Files named with playlist index (e.g., `001 - Song Title.mp3`)
- 🧹 Automatic cleanup of temporary files after 1 hour
- 🐳 Easy deployment with Docker Compose
- 🐛 Optional debug output streaming for troubleshooting

## Architecture

```
┌─────────────┐         ┌─────────────┐
│   Browser   │────────▶│   Backend   │
│   (User)    │  HTTP   │   (Bun)     │
└─────────────┘         └─────────────┘
                              │
                              │ spawns
                              ▼
                    ┌─────────────────┐
                    │     yt-dlp      │
                    └─────────────────┘
```

The application now serves both the frontend UI and backend API from a single container/port, eliminating the need for CORS configuration and simplifying deployment.

## Quick Start

### Prerequisites

- Docker and Docker Compose installed on your system
- At least 5GB of free disk space

### Installation

1. Clone or download this project
2. (Optional) Copy `.env.example` to `.env` and configure host port (default: `HOST_PORT=3001`)
3. Build and start the services:

```bash
docker-compose up -d
```

4. Access the web interface at `http://localhost:3001` (or your configured `HOST_PORT`)

### Usage

1. Open `http://localhost:3001` in your browser (or your configured `HOST_PORT`)
2. Paste a YouTube playlist URL into the input field
3. Click "Download Playlist"
4. Wait for the download to complete (progress bar shows status)
   - You can click "Cancel Download" to stop the download at any time
5. Click "Download ZIP File" when ready
6. Extract the ZIP file to access all MP3s

## API Endpoints

### POST /api/download
Start a new playlist download.

**Request:**
```json
{
  "url": "https://www.youtube.com/playlist?list=..."
}
```

**Response:**
```json
{
  "sessionId": "uuid-string"
}
```

**Error Response (400):**
```json
{
  "error": "Invalid YouTube playlist URL"
}
```

### GET /api/progress/:sessionId
Get the current download progress.

**Response:**
```json
{
  "progress": 50,
  "status": "downloading",
  "currentFile": "005 - Song Title.mp3",
  "totalFiles": 10,
  "downloadedFiles": 5,
  "error": null
}
```

**Status values:**
- `pending` - Download queued
- `downloading` - Currently downloading
- `processing` - Creating ZIP file
- `complete` - Ready for download
- `error` - Download failed
- `cancelled` - Download cancelled by user

### DELETE /api/download/:sessionId
Cancel an ongoing download.

**Response:**
```json
{
  "message": "Download cancelled"
}
```

**Error Response (404):**
```json
{
  "error": "Session not found"
}
```

**Error Response (400):**
```json
{
  "error": "Cannot cancel download in current state"
}
```

### GET /api/download/:sessionId/zip
Download the ZIP file containing all MP3s.

**Response:** Binary ZIP file

**Error Response (404):**
```json
{
  "error": "Session not found"
}
```

### GET /health
Health check endpoint.

**Response:**
```json
{
  "status": "ok"
}
```

### GET /api/debug/:sessionId (Optional)
Stream debug logs from yt-dlp when debug mode is enabled.

**Response:** Server-Sent Events (SSE) stream

**Error Response (403):**
```json
{
  "error": "Debug mode is disabled"
}
```

**Note:** This endpoint is only available when `DEBUG_MODE=true` is set in the environment.

## Configuration

### Service Ports

The application port on the host can be configured via the `.env` file:

- **Default**: http://localhost:3001 (serves both web UI and API endpoints)
- **Customizable**: Set `HOST_PORT` in `.env` file

### Environment Variables

Environment variables can be configured in `.env` file:

| Variable | Default | Description |
|----------|---------|-------------|
| `HOST_PORT` | `3001` | Port exposed on the host machine |
| `PORT` | `3000` | Application port inside container (serves both UI and API) |
| `MAX_PLAYLIST_SIZE` | `100` | Maximum number of videos per playlist |
| `CLEANUP_TIMEOUT` | `3600000` | Time before cleanup (ms, default 1 hour) |
| `MAX_STORAGE_MB` | `5000` | Maximum storage usage in MB |
| `DEBUG_MODE` | `false` | Enable debug output streaming to frontend |

### Debug Mode

When `DEBUG_MODE=true`, the application provides additional debugging capabilities:

- **Debug log panel:** A collapsible panel appears in the UI showing real-time yt-dlp output
- **Streaming output:** Both stdout and stderr from yt-dlp are streamed via Server-Sent Events
- **Timestamped logs:** Each log line includes an ISO 8601 timestamp
- **Limited history:** Keeps the last 1000 log lines per session to manage memory

**To enable debug mode:**

1. Add `DEBUG_MODE=true` to your `.env` file
2. Restart the application: `docker-compose restart backend`
3. When downloading a playlist, a "Show Debug Logs" button will appear
4. Click the button to view real-time yt-dlp output

**Use cases:**
- Troubleshooting download failures
- Understanding why certain videos are skipped
- Monitoring yt-dlp behavior during downloads
- Identifying network or rate-limiting issues

**Note:** Debug mode is disabled by default for production use to reduce overhead and bandwidth.

## Troubleshooting

### Container won't start

**Problem:** Docker containers fail to start

**Solution:**
1. Check Docker is running: `docker ps`
2. View logs: `docker-compose logs`
3. Check port conflicts (ensure your configured `HOST_PORT` is available, default 3001)

### Download fails with "Invalid YouTube playlist URL"

**Problem:** URL validation fails

**Solution:**
- Ensure the URL is a public playlist (not private)
- Use the full playlist URL format: `https://www.youtube.com/playlist?list=...`
- Check that the playlist is accessible without login

### Download progress stuck

**Problem:** Progress bar stops updating

**Solution:**
1. Check backend logs: `docker-compose logs backend`
2. Verify yt-dlp is working: `docker-compose exec backend yt-dlp --version`
3. Enable debug mode (`DEBUG_MODE=true`) to see detailed yt-dlp output
4. YouTube may have rate-limited the IP - try again later

### ZIP file not available

**Problem:** Download completes but ZIP button doesn't appear

**Solution:**
1. Check session status via API: `GET /api/progress/:sessionId`
2. Look for errors in backend logs
3. Verify disk space: `docker-compose exec backend df -h /tmp`

### Out of disk space

**Problem:** Error about server storage being full

**Solution:**
1. Clean up old sessions (automatic after 1 hour)
2. Increase `MAX_STORAGE_MB` in docker-compose.yml
3. Manually clean: `docker-compose exec backend rm -rf /tmp/downloads/*`

### Large playlists timeout

**Problem:** Large playlists fail to complete

**Solution:**
1. Increase timeout values
2. Check network connection stability
3. Consider splitting large playlists into smaller ones

## Development

### Local Development

To run the backend locally without Docker:

```bash
cd backend
bun install
bun run index.ts
```

To run the application locally (serves both UI and API):

```bash
cd backend
bun install
bun run index.ts
```

Then access the application at http://localhost:3000 (or your configured `PORT`)

### Building Docker Images

```bash
docker-compose build
```

### Viewing Logs

```bash
# Backend service
docker-compose logs -f backend
```

### Stopping Services

```bash
docker-compose down
```

### Removing All Data

```bash
docker-compose down -v
docker-compose down --rmi all
```

## Security Notes

- This application is designed for public playlists only
- No authentication is implemented
- Files are stored temporarily and automatically cleaned up
- Consider running behind a reverse proxy with SSL for production use

## Limitations

- No support for private playlists (requires login)
- No audio quality options (defaults to best available)
- Single session at a time (no concurrent downloads)
- Maximum playlist size: 100 videos (configurable)
- Files are deleted after 1 hour (configurable)

## License

This project is provided as-is for personal use.

## Support

For issues or questions:
1. Check the troubleshooting section above
2. Review Docker logs for error messages
3. Verify all prerequisites are installed correctly
