# Backend Dockerfile - Bun with yt-dlp and ffmpeg
FROM oven/bun:1-alpine

# Install system dependencies
RUN apk add --no-cache \
    python3 \
    py3-pip \
    ffmpeg \
    wget

# Install yt-dlp
RUN pip3 install --no-cache-dir --break-system-packages yt-dlp

# Create app directory
WORKDIR /app

# Copy package files
COPY backend/package.json backend/bun.lockb* ./

# Install dependencies
RUN bun install --frozen-lockfile

# Copy backend source code
COPY backend/ ./

# Copy frontend files for serving
COPY frontend/ ./frontend

# Create downloads directory
RUN mkdir -p /tmp/downloads

# Expose port
EXPOSE 3000

# Set environment variables
ENV NODE_ENV=production
ENV PORT=3000

# Start the server directly
ENTRYPOINT ["bun", "index.ts"]
