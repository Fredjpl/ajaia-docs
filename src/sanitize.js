const sanitizeHtml = require('sanitize-html');

// Allow only what the editor can produce. Everything else (scripts, event handlers,
// iframes, styles) is stripped before storage.
const OPTIONS = {
  allowedTags: [
    'p', 'br', 'h1', 'h2', 'h3', 'strong', 'b', 'em', 'i', 'u', 's',
    'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'a', 'span',
  ],
  allowedAttributes: {
    a: ['href', 'target', 'rel'],
    li: ['data-list'],
    span: ['class'],
    pre: ['class', 'data-language'],
  },
  allowedClasses: { span: ['ql-ui'], pre: ['ql-syntax'] },
  allowedSchemes: ['http', 'https', 'mailto'],
  transformTags: {
    a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer', target: '_blank' }),
  },
};

function cleanHtml(html) {
  return sanitizeHtml(String(html ?? ''), OPTIONS);
}

module.exports = { cleanHtml };
