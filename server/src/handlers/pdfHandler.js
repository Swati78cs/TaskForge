const PDFDocument = require('pdfkit');

/**
 * Build a PDF document in memory from job payload fields.
 * Does not write to the local filesystem.
 *
 * @param {object} payload - { title?: string, content?: string, author?: string }
 * @param {object} [options] - { generatedAt?: Date|string }
 * @returns {Promise<Buffer>}
 */
const buildPdfBuffer = (payload = {}, options = {}) => {
  const {
    title = 'TaskForge Document',
    content = 'TaskForge PDF content generated successfully.',
    author = 'TaskForge System',
  } = payload || {};

  const generatedDate = options.generatedAt ? new Date(options.generatedAt) : new Date();
  const displayDate = Number.isNaN(generatedDate.getTime())
    ? new Date().toLocaleString()
    : generatedDate.toLocaleString();

  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 50 });
      const chunks = [];

      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', (err) => reject(new Error(`PDFKit stream error: ${err.message}`)));

      // Document styling & content
      doc.fontSize(24).fillColor('#1E293B').text('TaskForge PDF Generator', { align: 'center' });
      doc.moveDown(1);
      doc.fontSize(18).fillColor('#2563EB').text(String(title));
      doc.fontSize(10).fillColor('#64748B').text(`Author: ${author} | Date: ${displayDate}`);
      doc.moveDown(1.5);
      doc.fontSize(12).fillColor('#0F172A').text(String(content), { align: 'justify', lineGap: 4 });

      doc.moveDown(2);
      doc.fontSize(10).fillColor('#94A3B8').text('--- Generated automatically by TaskForge Distributed Worker System ---', { align: 'center' });

      doc.end();
    } catch (err) {
      reject(new Error(`PDF generation failed: ${err.message}`));
    }
  });
};

/**
 * generate_pdf handler
 * Validates PDF generation in memory without relying on ephemeral disk storage.
 * Payload: { title: string, content: string, author?: string }
 */
const generatePdfHandler = async (payload = {}, mongoJob = null) => {
  const generatedAt = new Date();
  const pdfBuffer = await buildPdfBuffer(payload, { generatedAt });
  const filename = mongoJob?._id
    ? `taskforge-${mongoJob._id}.pdf`
    : `document-${Date.now()}-${Math.random().toString(36).substring(7)}.pdf`;

  return {
    status: 'GENERATED',
    filename,
    storage: 'ON_DEMAND',
    fileSizeBytes: pdfBuffer.length,
    pages: 1,
    createdAt: generatedAt.toISOString(),
  };
};

generatePdfHandler.buildPdfBuffer = buildPdfBuffer;

module.exports = generatePdfHandler;
