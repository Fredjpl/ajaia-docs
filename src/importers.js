const path = require('node:path');
const mammoth = require('mammoth');
const { marked } = require('marked');
const { cleanHtml } = require('./sanitize');

const SUPPORTED_EXTENSIONS = ['.txt', '.md', '.docx'];
const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MB

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function textToHtml(text) {
  return text
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

// Quill represents both list kinds as <ol><li data-list="bullet|ordered">. Plain
// <ul>/<ol> also load fine through Quill's clipboard, so we keep standard HTML here.
async function fileToDocument(file) {
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    const err = new Error(`Unsupported file type "${ext || 'unknown'}". Supported: ${SUPPORTED_EXTENSIONS.join(', ')}`);
    err.status = 400;
    throw err;
  }
  if (!file.buffer || file.buffer.length === 0) {
    const err = new Error('The uploaded file is empty.');
    err.status = 400;
    throw err;
  }

  let html;
  if (ext === '.docx') {
    try {
      const result = await mammoth.convertToHtml({ buffer: file.buffer });
      html = result.value;
    } catch {
      const err = new Error('Could not read this .docx file. Is it a valid Word document?');
      err.status = 400;
      throw err;
    }
  } else {
    const text = file.buffer.toString('utf8');
    html = ext === '.md' ? marked.parse(text) : textToHtml(text);
  }

  const title = path.basename(file.originalname, ext).slice(0, 200).trim() || 'Imported document';
  return { title, content_html: cleanHtml(html) };
}

module.exports = { fileToDocument, SUPPORTED_EXTENSIONS, MAX_UPLOAD_BYTES };
