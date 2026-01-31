// API base URL - now using relative paths since frontend and backend are same-origin
const API_BASE_URL = '';

// DOM elements
const playlistUrlInput = document.getElementById('playlist-url');
const downloadBtn = document.getElementById('download-btn');
const progressSection = document.getElementById('progress-section');
const progressStatus = document.getElementById('progress-status');
const progressPercentage = document.getElementById('progress-percentage');
const progressBar = document.getElementById('progress-bar');
const currentFile = document.getElementById('current-file');
const fileCount = document.getElementById('file-count');
const downloadSection = document.getElementById('download-section');
const zipBtn = document.getElementById('zip-btn');
const errorSection = document.getElementById('error-section');
const errorMessage = document.getElementById('error-message');
const retryBtn = document.getElementById('retry-btn');
const debugSection = document.getElementById('debug-section');
const debugToggle = document.getElementById('debug-toggle');
const debugContent = document.getElementById('debug-content');
const debugOutput = document.getElementById('debug-output');
const cancelBtn = document.getElementById('cancel-btn');

// State
let currentSessionId = null;
let pollingInterval = null;
let debugModeEnabled = false;
let debugEventSource = null;
let isDownloading = false;

// URL validation
function isValidYouTubeUrl(url) {
    const patterns = [
        /^https?:\/\/(www\.)?youtube\.com\/playlist\?list=[\w-]+/,
        /^https?:\/\/(www\.)?youtube\.com\/watch\?v=[\w-]+&list=[\w-]+/,
        /^https?:\/\/youtu\.be\/[\w-]+\?list=[\w-]+/,
    ];
    return patterns.some(pattern => pattern.test(url));
}

// UI helpers
function showProgressSection() {
    progressSection.classList.remove('hidden');
    downloadSection.classList.add('hidden');
    errorSection.classList.add('hidden');
}

function showDownloadSection() {
    progressSection.classList.add('hidden');
    downloadSection.classList.remove('hidden');
    errorSection.classList.add('hidden');
}

function showErrorSection(message) {
    progressSection.classList.add('hidden');
    downloadSection.classList.add('hidden');
    errorSection.classList.remove('hidden');
    errorMessage.textContent = message;
}

function showDebugSection() {
    debugSection.classList.remove('hidden');
}

function hideDebugSection() {
    debugSection.classList.add('hidden');
}

function hideAllSections() {
    progressSection.classList.add('hidden');
    downloadSection.classList.add('hidden');
    errorSection.classList.add('hidden');
}

function updateProgress(progress, status, currentFileName, totalFiles, downloadedFiles) {
    progressBar.style.width = `${progress}%`;
    progressPercentage.textContent = `${Math.round(progress)}%`;
    
    const statusMessages = {
        'pending': 'Starting download...',
        'downloading': 'Downloading...',
        'processing': 'Creating ZIP file...',
        'complete': 'Download complete!',
        'error': 'Error occurred',
        'cancelled': 'Download cancelled'
    };
    
    progressStatus.textContent = statusMessages[status] || status;
    
    if (currentFileName) {
        currentFile.textContent = `Current: ${currentFileName}`;
    } else {
        currentFile.textContent = '';
    }
    
    if (totalFiles > 0) {
        fileCount.textContent = `Files: ${downloadedFiles}/${totalFiles}`;
    } else {
        fileCount.textContent = '';
    }
}

// API calls
async function startDownload(url) {
    const response = await fetch(`${API_BASE_URL}/api/download`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
        },
        body: JSON.stringify({ url }),
    });
    
    if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Failed to start download');
    }
    
    return response.json();
}

async function getProgress(sessionId) {
    const response = await fetch(`${API_BASE_URL}/api/progress/${sessionId}`);
    
    if (!response.ok) {
        throw new Error('Failed to get progress');
    }
    
    return response.json();
}

async function downloadZip(sessionId) {
    const response = await fetch(`${API_BASE_URL}/api/download/${sessionId}/zip`);
    
    if (!response.ok) {
        throw new Error('Failed to download ZIP file');
    }
    
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `playlist-${sessionId}.zip`;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(a);
}

async function cancelDownload(sessionId) {
    const response = await fetch(`${API_BASE_URL}/api/download/${sessionId}`, {
        method: 'DELETE',
    });
    
    if (!response.ok) {
        throw new Error('Failed to cancel download');
    }
    
    return response.json();
}

// Debug mode detection
async function checkDebugMode() {
    try {
        const response = await fetch(`${API_BASE_URL}/health`);
        return response.ok;
    } catch {
        return false;
    }
}

// SSE client for debug logs
function startDebugStream(sessionId) {
    if (!debugModeEnabled) return;
    
    stopDebugStream();
    
    debugEventSource = new EventSource(`${API_BASE_URL}/api/debug/${sessionId}`);
    
    debugEventSource.onmessage = (event) => {
        const logLine = event.data;
        debugOutput.textContent += logLine + '\n';
        // Auto-scroll to bottom
        debugOutput.scrollTop = debugOutput.scrollHeight;
    };
    
    debugEventSource.onerror = () => {
        debugOutput.textContent += '[Connection closed]\n';
        stopDebugStream();
    };
    
    debugEventSource.onopen = () => {
        debugOutput.textContent += '[Connected to debug stream]\n';
    };
}

function stopDebugStream() {
    if (debugEventSource) {
        debugEventSource.close();
        debugEventSource = null;
    }
}

// Polling
function startPolling(sessionId) {
    currentSessionId = sessionId;
    
    // Start debug stream if enabled
    startDebugStream(sessionId);
    
    pollingInterval = setInterval(async () => {
        try {
            const progress = await getProgress(sessionId);
            updateProgress(
                progress.progress,
                progress.status,
                progress.currentFile,
                progress.totalFiles,
                progress.downloadedFiles
            );
            
            if (progress.status === 'complete') {
                stopPolling();
                showDownloadSection();
                hideDebugSection();
                resetDownloadButton();
            } else if (progress.status === 'error') {
                stopPolling();
                showErrorSection(progress.error || 'Download failed');
                hideDebugSection();
                resetDownloadButton();
            } else if (progress.status === 'cancelled') {
                stopPolling();
                hideAllSections();
                resetDownloadButton();
            }
        } catch (error) {
            stopPolling();
            showErrorSection(error.message || 'Failed to get progress');
        }
    }, 1000); // Poll every second
}

function stopPolling() {
    if (pollingInterval) {
        clearInterval(pollingInterval);
        pollingInterval = null;
    }
    stopDebugStream();
}

function resetDownloadButton() {
    downloadBtn.disabled = false;
    downloadBtn.textContent = 'Download Playlist';
    isDownloading = false;
}

// Event listeners
downloadBtn.addEventListener('click', async () => {
    const url = playlistUrlInput.value.trim();
    
    if (!url) {
        showErrorSection('Please enter a playlist URL');
        return;
    }
    
    if (!isValidYouTubeUrl(url)) {
        showErrorSection('Please enter a valid YouTube playlist URL');
        return;
    }
    
    downloadBtn.disabled = true;
    downloadBtn.textContent = 'Starting...';
    hideAllSections();
    showProgressSection();
    if (debugModeEnabled) {
        showDebugSection();
    }
    updateProgress(0, 'pending', '', 0, 0);
    
    try {
        const { sessionId } = await startDownload(url);
        currentSessionId = sessionId;
        isDownloading = true;
        downloadBtn.disabled = false;
        downloadBtn.textContent = 'Cancel Download';
        startPolling(sessionId);
    } catch (error) {
        showErrorSection(error.message);
        resetDownloadButton();
    }
});

zipBtn.addEventListener('click', async () => {
    if (!currentSessionId) return;
    
    zipBtn.disabled = true;
    zipBtn.textContent = 'Downloading...';
    
    try {
        await downloadZip(currentSessionId);
    } catch (error) {
        showErrorSection(error.message || 'Failed to download ZIP file');
    } finally {
        zipBtn.disabled = false;
        zipBtn.textContent = 'Download ZIP File';
    }
});

retryBtn.addEventListener('click', () => {
    hideAllSections();
    playlistUrlInput.focus();
});

// Debug toggle button
debugToggle.addEventListener('click', () => {
    const isHidden = debugContent.classList.contains('hidden');
    if (isHidden) {
        debugContent.classList.remove('hidden');
        debugToggle.textContent = 'Hide Debug Logs';
    } else {
        debugContent.classList.add('hidden');
        debugToggle.textContent = 'Show Debug Logs';
    }
});

// Cancel button event listener
cancelBtn.addEventListener('click', async () => {
    if (!currentSessionId || !isDownloading) return;
    
    cancelBtn.disabled = true;
    cancelBtn.textContent = 'Cancelling...';
    
    try {
        await cancelDownload(currentSessionId);
        stopPolling();
        hideAllSections();
        resetDownloadButton();
    } catch (error) {
        showErrorSection(error.message || 'Failed to cancel download');
        resetDownloadButton();
    } finally {
        cancelBtn.disabled = false;
        cancelBtn.textContent = 'Cancel Download';
    }
});

// Handle Enter key in input
playlistUrlInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
        downloadBtn.click();
    }
});

// Initialize: check if debug mode is enabled
(async () => {
    // Try to connect to debug endpoint to check if debug mode is enabled
    try {
        const response = await fetch(`${API_BASE_URL}/api/debug/test`, {
            method: 'GET',
        });
        // If we get 403, debug mode exists but is disabled
        // If we get 404, debug mode doesn't exist
        // If we get 200, debug mode is enabled (though session won't exist)
        if (response.status === 403) {
            debugModeEnabled = false;
        } else if (response.status === 404) {
            debugModeEnabled = false;
        } else {
            // Check response body
            const data = await response.json();
            debugModeEnabled = !data.error || !data.error.includes('disabled');
        }
    } catch {
        debugModeEnabled = false;
    }
})();
