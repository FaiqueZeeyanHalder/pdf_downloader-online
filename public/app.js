const tabUpload = document.getElementById('tab-upload');
const tabDownload = document.getElementById('tab-download');
const panelUpload = document.getElementById('panel-upload');
const panelDownload = document.getElementById('panel-download');

const dropZone = document.getElementById('drop-zone');
const fileInput = document.getElementById('file-input');
const selectedFileBox = document.getElementById('selected-file');
const fileNameEl = document.getElementById('file-name');
const fileSizeEl = document.getElementById('file-size');
const clearFileBtn = document.getElementById('clear-file');
const uploadBtn = document.getElementById('upload-btn');

const uploadProgressWrap = document.getElementById('upload-progress-wrap');
const uploadProgressFill = document.getElementById('upload-progress-fill');
const uploadStatus = document.getElementById('upload-status');
const uploadError = document.getElementById('upload-error');
const uploadResult = document.getElementById('upload-result');
const resultIdEl = document.getElementById('result-id');
const copyIdBtn = document.getElementById('copy-id-btn');
const copyLinkBtn = document.getElementById('copy-link-btn');
const uploadAnotherBtn = document.getElementById('upload-another-btn');

const downloadForm = document.getElementById('download-form');
const downloadIdInput = document.getElementById('download-id-input');
const downloadBtn = document.getElementById('download-btn');
const downloadProgressWrap = document.getElementById('download-progress-wrap');
const downloadProgressFill = document.getElementById('download-progress-fill');
const downloadStatus = document.getElementById('download-status');
const downloadError = document.getElementById('download-error');
const downloadSuccess = document.getElementById('download-success');

let selectedFile = null;
let lastUploadedId = null;

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

function switchMode(mode) {
  const isUpload = mode === 'upload';
  tabUpload.classList.toggle('active', isUpload);
  tabUpload.setAttribute('aria-selected', String(isUpload));
  tabDownload.classList.toggle('active', !isUpload);
  tabDownload.setAttribute('aria-selected', String(!isUpload));
  panelUpload.classList.toggle('hidden', !isUpload);
  panelDownload.classList.toggle('hidden', isUpload);
}

tabUpload.addEventListener('click', () => switchMode('upload'));
tabDownload.addEventListener('click', () => switchMode('download'));

function setFile(file) {
  uploadError.classList.add('hidden');
  uploadResult.classList.add('hidden');

  if (!file) {
    selectedFile = null;
    selectedFileBox.classList.add('hidden');
    uploadBtn.disabled = true;
    return;
  }

  const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  if (!isPdf) {
    showUploadError('Please select a valid PDF (.pdf) file.');
    return;
  }

  selectedFile = file;
  fileNameEl.textContent = file.name;
  fileSizeEl.textContent = formatBytes(file.size);
  selectedFileBox.classList.remove('hidden');
  uploadBtn.disabled = false;
}

function showUploadError(msg) {
  uploadError.textContent = msg;
  uploadError.classList.remove('hidden');
}

dropZone.addEventListener('click', () => fileInput.click());
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fileInput.click();
  }
});

fileInput.addEventListener('change', () => {
  if (fileInput.files && fileInput.files[0]) {
    setFile(fileInput.files[0]);
  }
});

dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('dragover');
});

dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('dragover');
});

dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('dragover');
  if (e.dataTransfer.files && e.dataTransfer.files[0]) {
    setFile(e.dataTransfer.files[0]);
  }
});

clearFileBtn.addEventListener('click', () => {
  fileInput.value = '';
  setFile(null);
});

uploadAnotherBtn.addEventListener('click', () => {
  fileInput.value = '';
  setFile(null);
  uploadProgressWrap.classList.add('hidden');
  uploadResult.classList.add('hidden');
});

async function uploadChunked(file, initData) {
  const chunkSize = initData.chunkSize || 3.5 * 1024 * 1024;
  const totalChunks = Math.ceil(file.size / chunkSize);

  for (let index = 0; index < totalChunks; index++) {
    const start = index * chunkSize;
    const end = Math.min(start + chunkSize, file.size);
    const chunk = file.slice(start, end);

    const res = await fetch(
      `/api/upload/chunk?id=${encodeURIComponent(initData.id)}&index=${index}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: chunk,
      }
    );

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Chunk ${index + 1} failed.`);
    }

    const pct = Math.round(((index + 1) / totalChunks) * 100);
    uploadProgressFill.style.width = `${pct}%`;
    uploadStatus.textContent = `Uploading... ${pct}% (${formatBytes(end)} / ${formatBytes(file.size)})`;
  }

  uploadStatus.textContent = 'Finalizing file...';
  const completeRes = await fetch('/api/upload/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: initData.id,
      totalChunks,
      filename: file.name,
      size: file.size,
    }),
  });

  if (!completeRes.ok) {
    const errData = await completeRes.json().catch(() => ({}));
    throw new Error(errData.error || 'Failed to finalize upload.');
  }

  return completeRes.json();
}

async function uploadVercelBlob(file, initData) {
  const { upload } = await import('https://esm.sh/@vercel/blob@0.27.0/client');
  const blob = await upload(`pdfs/${initData.id}.pdf`, file, {
    access: 'public',
    handleUploadUrl: '/api/upload/blob-token',
    multipart: file.size > 10 * 1024 * 1024,
    onUploadProgress: ({ percentage }) => {
      const pct = Math.round(percentage);
      uploadProgressFill.style.width = `${pct}%`;
      uploadStatus.textContent = `Uploading... ${pct}%`;
    },
  });

  uploadStatus.textContent = 'Saving file ID...';
  const completeRes = await fetch('/api/upload/complete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: initData.id,
      blobUrl: blob.url,
      filename: file.name,
      size: file.size,
    }),
  });

  if (!completeRes.ok) {
    const errData = await completeRes.json().catch(() => ({}));
    throw new Error(errData.error || 'Failed to finalize upload.');
  }

  return completeRes.json();
}

uploadBtn.addEventListener('click', async () => {
  if (!selectedFile) return;

  uploadBtn.disabled = true;
  clearFileBtn.disabled = true;
  uploadError.classList.add('hidden');
  uploadResult.classList.add('hidden');
  uploadProgressWrap.classList.remove('hidden');
  uploadProgressFill.style.width = '0%';
  uploadStatus.textContent = 'Initializing upload...';

  try {
    const initRes = await fetch('/api/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: selectedFile.name,
        size: selectedFile.size,
        contentType: 'application/pdf',
      }),
    });

    const initData = await initRes.json().catch(() => ({}));
    if (!initRes.ok) {
      throw new Error(initData.error || 'Could not initialize upload.');
    }

    const result =
      initData.mode === 'vercel-blob'
        ? await uploadVercelBlob(selectedFile, initData)
        : await uploadChunked(selectedFile, initData);

    lastUploadedId = result.id;
    resultIdEl.textContent = result.id;
    uploadProgressWrap.classList.add('hidden');
    uploadResult.classList.remove('hidden');
  } catch (err) {
    uploadProgressWrap.classList.add('hidden');
    showUploadError(err.message || 'Upload failed.');
    uploadBtn.disabled = false;
  } finally {
    clearFileBtn.disabled = false;
  }
});

copyIdBtn.addEventListener('click', async () => {
  if (!lastUploadedId) return;
  await navigator.clipboard.writeText(lastUploadedId);
  copyIdBtn.textContent = 'Copied!';
  setTimeout(() => (copyIdBtn.textContent = 'Copy ID'), 1500);
});

copyLinkBtn.addEventListener('click', async () => {
  if (!lastUploadedId) return;
  const link = `${window.location.origin}/?id=${encodeURIComponent(lastUploadedId)}`;
  await navigator.clipboard.writeText(link);
  copyLinkBtn.textContent = 'Link Copied!';
  setTimeout(() => (copyLinkBtn.textContent = 'Copy Download Link'), 1500);
});

/* Download logic */
function triggerBrowserDownload(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'document.pdf';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

downloadForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = downloadIdInput.value.trim().toUpperCase();
  downloadError.classList.add('hidden');
  downloadSuccess.classList.add('hidden');

  if (!/^[A-Z0-9]{6,16}$/.test(id)) {
    downloadError.textContent = 'Please enter a valid file ID (6-16 letters/numbers).';
    downloadError.classList.remove('hidden');
    return;
  }

  downloadBtn.disabled = true;
  downloadProgressWrap.classList.remove('hidden');
  downloadProgressFill.style.width = '10%';
  downloadStatus.textContent = 'Looking up file...';

  try {
    const infoRes = await fetch(`/api/info?id=${encodeURIComponent(id)}`);
    const info = await infoRes.json().catch(() => ({}));
    if (!infoRes.ok) {
      throw new Error(info.error || 'File not found.');
    }

    if (info.downloadMode === 'chunked') {
      const parts = [];
      for (let i = 0; i < info.totalChunks; i++) {
        const res = await fetch(
          `/api/download?id=${encodeURIComponent(id)}&chunk=${i}`
        );
        if (!res.ok) {
          throw new Error(`Failed to download chunk ${i + 1}.`);
        }
        parts.push(await res.blob());
        const pct = Math.round(((i + 1) / info.totalChunks) * 100);
        downloadProgressFill.style.width = `${pct}%`;
        downloadStatus.textContent = `Downloading ${info.filename}... ${pct}%`;
      }
      const fullBlob = new Blob(parts, { type: 'application/pdf' });
      const blobUrl = URL.createObjectURL(fullBlob);
      triggerBrowserDownload(blobUrl, info.filename);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } else {
      downloadProgressFill.style.width = '100%';
      downloadStatus.textContent = `Starting download for ${info.filename}...`;
      triggerBrowserDownload(info.downloadUrl, info.filename);
    }

    downloadProgressWrap.classList.add('hidden');
    downloadSuccess.textContent = `Downloading "${info.filename}" (${formatBytes(info.size)}).`;
    downloadSuccess.classList.remove('hidden');
  } catch (err) {
    downloadProgressWrap.classList.add('hidden');
    downloadError.textContent = err.message || 'Download failed.';
    downloadError.classList.remove('hidden');
  } finally {
    downloadBtn.disabled = false;
  }
});

// Support ?id=XXXX direct links
const urlParams = new URLSearchParams(window.location.search);
const presetId = urlParams.get('id');
if (presetId) {
  switchMode('download');
  downloadIdInput.value = presetId.trim().toUpperCase();
}
