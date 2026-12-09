import PDFDocument from 'pdfkit';
import { TIMEZONE } from '../shared/constants.js';

export interface PdfOrderRow {
  serial: number;
  nameOnShirt: string;
  size: string;
  numberOnShirt: number;
  phone: string;
}

export interface OrdersPdfOptions {
  title?: string;
  generatedAt?: Date;
  filterSummary?: string;
  includePhone: boolean;
  rows: PdfOrderRow[];
}

interface ColumnDef {
  key: 'serial' | 'nameOnShirt' | 'size' | 'numberOnShirt' | 'phone';
  label: string;
  width: number;
  align?: 'left' | 'center' | 'right';
}

export async function buildOrdersPdf(options: OrdersPdfOptions): Promise<Buffer> {
  const doc = new PDFDocument({
    size: 'A4',
    margin: 40,
    bufferPages: true,
    info: {
      Title: options.title ?? 'T-Shirt Production Orders',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const left = doc.page.margins.left;
  const usableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const generatedAt = options.generatedAt ?? new Date();
  const formattedDate = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: TIMEZONE,
  }).format(generatedAt);

  // Document title & metadata
  doc
    .fillColor('#101827')
    .font('Helvetica-Bold')
    .fontSize(17)
    .text(options.title ?? 'T-Shirt Production Order List', left, doc.page.margins.top);

  doc
    .fillColor('#536174')
    .font('Helvetica')
    .fontSize(9.5)
    .text(`Generated: ${formattedDate} (${TIMEZONE})   |   Total orders: ${options.rows.length}`, {
      width: usableWidth,
    });

  if (options.filterSummary) {
    doc.text(options.filterSummary, { width: usableWidth });
  }

  doc.moveDown(0.75);

  const columns: ColumnDef[] = options.includePhone
    ? [
        { key: 'serial', label: '#', width: 38, align: 'center' },
        { key: 'nameOnShirt', label: 'Name on T-shirt', width: 205, align: 'left' },
        { key: 'size', label: 'Size', width: 62, align: 'center' },
        { key: 'numberOnShirt', label: 'Number', width: 75, align: 'center' },
        { key: 'phone', label: 'Phone Number', width: usableWidth - 380, align: 'left' },
      ]
    : [
        { key: 'serial', label: '#', width: 45, align: 'center' },
        { key: 'nameOnShirt', label: 'Name on T-shirt', width: 295, align: 'left' },
        { key: 'size', label: 'Size', width: 85, align: 'center' },
        { key: 'numberOnShirt', label: 'Number', width: usableWidth - 425, align: 'center' },
      ];

  const drawHeader = (startY: number): number => {
    const headerHeight = 24;
    doc.save();
    doc.rect(left, startY, usableWidth, headerHeight).fill('#101827');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9.5);
    let x = left;
    for (const col of columns) {
      doc.text(col.label, x + 6, startY + 7, {
        width: col.width - 12,
        align: col.align ?? 'left',
        lineBreak: false,
      });
      x += col.width;
    }
    doc.restore();
    return startY + headerHeight;
  };

  let y = drawHeader(doc.y);
  const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 22;

  if (options.rows.length === 0) {
    doc
      .rect(left, y, usableWidth, 34)
      .strokeColor('#e2e8f0')
      .stroke();
    doc
      .fillColor('#667386')
      .font('Helvetica')
      .fontSize(10)
      .text('No orders matched the selected export filters.', left + 10, y + 11, {
        width: usableWidth - 20,
        align: 'center',
      });
  } else {
    options.rows.forEach((row, idx) => {
      doc.font('Helvetica').fontSize(9.5);
      const nameCol = columns.find((c) => c.key === 'nameOnShirt')!;
      const phoneCol = columns.find((c) => c.key === 'phone');

      const nameHeight = doc.heightOfString(row.nameOnShirt || '-', {
        width: nameCol.width - 12,
      });
      const phoneHeight = phoneCol
        ? doc.heightOfString(row.phone || '-', { width: phoneCol.width - 12 })
        : 0;
      const rowHeight = Math.max(22, Math.ceil(Math.max(nameHeight, phoneHeight)) + 10);

      if (y + rowHeight > bottomLimit()) {
        doc.addPage();
        y = drawHeader(doc.page.margins.top);
      }

      if (idx % 2 === 1) {
        doc.save();
        doc.rect(left, y, usableWidth, rowHeight).fill('#f8fafc');
        doc.restore();
      }

      doc
        .save()
        .rect(left, y, usableWidth, rowHeight)
        .strokeColor('#e2e8f0')
        .lineWidth(0.6)
        .stroke()
        .restore();

      doc.fillColor('#182230').font('Helvetica').fontSize(9.5);

      let x = left;
      for (const col of columns) {
        const value =
          col.key === 'serial'
            ? String(row.serial)
            : col.key === 'numberOnShirt'
              ? String(row.numberOnShirt)
              : row[col.key] || '-';
        doc.text(value, x + 6, y + 6, {
          width: col.width - 12,
          align: col.align ?? 'left',
        });
        x += col.width;
      }

      y += rowHeight;
    });
  }

  // Footer page numbers across all pages
  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc
      .fillColor('#8591a2')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `Page ${i + 1} of ${range.count}`,
        left,
        doc.page.height - doc.page.margins.bottom + 6,
        { width: usableWidth, align: 'right', lineBreak: false },
      );
  }

  doc.end();
  return done;
}
