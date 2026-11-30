const test = require('node:test');
const assert = require('node:assert/strict');
const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');
const { makeApp, loginAs } = require('./helpers');

test('R7: .txt import creates a new owned document with paragraphs', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const res = await alice
    .post('/api/documents/import')
    .attach('file', Buffer.from('First line\nsecond <b>line</b>\n\nNew paragraph'), 'notes.txt');
  assert.equal(res.status, 201);
  assert.equal(res.body.document.title, 'notes');
  assert.equal(res.body.document.role, 'owner');
  assert.equal(
    res.body.document.content_html,
    '<p>First line<br />second &lt;b&gt;line&lt;/b&gt;</p><p>New paragraph</p>'
  );
});

test('R7: .md import converts headings, emphasis and lists', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const md = '# Title\n\nSome **bold** and *italic*.\n\n- one\n- two\n\n1. first\n';
  const res = await alice.post('/api/documents/import').attach('file', Buffer.from(md), 'readme.md');
  assert.equal(res.status, 201);
  const html = res.body.document.content_html;
  assert.match(html, /<h1>Title<\/h1>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<ul>\s*<li>one<\/li>/);
  assert.match(html, /<ol>\s*<li>first<\/li>/);
});

test('R7: .docx import converts a real Word document', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');
  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({ text: 'Quarterly Report', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ children: [new TextRun({ text: 'Revenue grew', bold: true }), new TextRun(' this quarter.')] }),
      ],
    }],
  });
  const buf = await Packer.toBuffer(doc);
  const res = await alice.post('/api/documents/import').attach('file', buf, 'report.docx');
  assert.equal(res.status, 201);
  assert.equal(res.body.document.title, 'report');
  assert.match(res.body.document.content_html, /<h1>Quarterly Report<\/h1>/);
  assert.match(res.body.document.content_html, /<strong>Revenue grew<\/strong>/);
});

test('R8: rejects unsupported, empty, corrupt, oversized and missing files', async () => {
  const app = makeApp();
  const alice = await loginAs(app, 'alice@ajaia.test');

  const pdf = await alice.post('/api/documents/import').attach('file', Buffer.from('%PDF'), 'x.pdf');
  assert.equal(pdf.status, 400);
  assert.match(pdf.body.error, /Unsupported file type/);

  const empty = await alice.post('/api/documents/import').attach('file', Buffer.alloc(0), 'empty.txt');
  assert.equal(empty.status, 400);

  const corrupt = await alice.post('/api/documents/import').attach('file', Buffer.from('not a zip'), 'bad.docx');
  assert.equal(corrupt.status, 400);

  const big = await alice.post('/api/documents/import').attach('file', Buffer.alloc(2 * 1024 * 1024 + 1, 'a'), 'big.txt');
  assert.equal(big.status, 413);

  const none = await alice.post('/api/documents/import');
  assert.equal(none.status, 400);
});
