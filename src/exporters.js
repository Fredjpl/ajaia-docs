const TurndownService = require('turndown');

const turndown = new TurndownService({ headingStyle: 'atx', bulletListMarker: '-', emDelimiter: '*' });

// Quill stores both list kinds as <ol><li data-list="bullet|ordered">; standard
// converters would number every item, so render each item from its own data-list.
turndown.addRule('quillListItem', {
  filter: (node) => node.nodeName === 'LI' && node.getAttribute('data-list'),
  replacement(content, node) {
    let marker = '- ';
    if (node.getAttribute('data-list') === 'ordered') {
      let n = 1;
      for (let s = node.previousElementSibling; s && s.getAttribute('data-list') === 'ordered'; s = s.previousElementSibling) n++;
      marker = `${n}. `;
    }
    return marker + content.trim().replace(/\n/g, '\n   ') + '\n';
  },
});
turndown.addRule('underline', { filter: ['u'], replacement: (content) => `<u>${content}</u>` });
turndown.addRule('strike', { filter: ['s', 'del'], replacement: (content) => `~~${content}~~` });
turndown.remove((node) => node.nodeName === 'SPAN' && /\bql-ui\b/.test(node.getAttribute('class') || ''));

function htmlToMarkdown(html) {
  return turndown.turndown(String(html || '')).trim() + '\n';
}

module.exports = { htmlToMarkdown };
