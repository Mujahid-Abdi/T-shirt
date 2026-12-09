import { existsSync } from 'node:fs';
import PDFDocument from 'pdfkit';
import { resolveBrandingAsset } from '../config/branding.js';
import { TIMEZONE } from '../shared/constants.js';

export interface PdfOrderRow {
  serial: number;
  nameOnShirt: string;
  size: string;
  numberOnShirt: number;
  price?: number | null;
  phone: string;
}

export interface PdfOrderSection {
  title: string;
  displayOrder: number | null;
  rows: PdfOrderRow[];
}

export interface OrdersPdfOptions {
  title?: string;
  generatedAt?: Date;
  filterSummary?: string;
  includePhone: boolean;
  rows?: PdfOrderRow[];
  sections?: PdfOrderSection[];
  logoPath?: string | null;
}

interface ColumnDef {
  key: 'serial' | 'nameOnShirt' | 'size' | 'numberOnShirt' | 'price' | 'phone';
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
      Title: options.title ?? 'HUMSJ T-Shirt Production Orders',
    },
  });

  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));

  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const sections: PdfOrderSection[] =
    options.sections && options.sections.length > 0
      ? options.sections
      : [{ title: options.title ?? 'All T-Shirt Designs', displayOrder: null, rows: options.rows ?? [] }];

  const totalOrders = sections.reduce((sum, s) => sum + s.rows.length, 0);
  const left = doc.page.margins.left;
  const usableWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const generatedAt = options.generatedAt ?? new Date();
  const formattedDate = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: TIMEZONE,
  }).format(generatedAt);

  const logoPath =
    options.logoPath === undefined ? resolveBrandingAsset('humsj-logo.png') : options.logoPath;
  const hasLogo = Boolean(logoPath && existsSync(logoPath));
  const titleX = hasLogo ? left + 54 : left;
  const titleWidth = hasLogo ? usableWidth - 54 : usableWidth;
  const topY = doc.page.margins.top;

  if (hasLogo && logoPath) {
    try {
      doc.image(logoPath, left, topY, { width: 44, height: 44 });
    } catch {
      // Skip logo image gracefully if unreadable
    }
  }

  doc
    .fillColor('#087e8b')
    .font('Helvetica-Bold')
    .fontSize(9)
    .text('HARAMAYA UNIVERSITY MUSLIM STUDENTS JEMA’A (HUMSJ)', titleX, topY + 1, {
      width: titleWidth,
    });

  doc
    .fillColor('#101827')
    .font('Helvetica-Bold')
    .fontSize(16)
    .text(options.title ?? 'HUMSJ T-Shirt Production Order List', titleX, doc.y + 1, {
      width: titleWidth,
    });

  doc
    .fillColor('#536174')
    .font('Helvetica')
    .fontSize(9.5)
    .text(`Generated: ${formattedDate} (${TIMEZONE})   |   Total orders: ${totalOrders}`, titleX, doc.y + 2, {
      width: titleWidth,
    });

  if (options.filterSummary) {
    doc.text(options.filterSummary, titleX, doc.y + 1, { width: titleWidth });
  }

  doc.y = Math.max(doc.y + 10, topY + (hasLogo ? 52 : 42));

  const columns: ColumnDef[] = options.includePhone
    ? [
        { key: 'serial', label: '#', width: 34, align: 'center' },
        { key: 'nameOnShirt', label: 'Name on T-shirt', width: 175, align: 'left' },
        { key: 'size', label: 'Size', width: 48, align: 'center' },
        { key: 'numberOnShirt', label: 'Number', width: 58, align: 'center' },
        { key: 'price', label: 'Price', width: 82, align: 'right' },
        { key: 'phone', label: 'Phone Number', width: usableWidth - 397, align: 'left' },
      ]
    : [
        { key: 'serial', label: '#', width: 38, align: 'center' },
        { key: 'nameOnShirt', label: 'Name on T-shirt', width: 245, align: 'left' },
        { key: 'size', label: 'Size', width: 55, align: 'center' },
        { key: 'numberOnShirt', label: 'Number', width: 65, align: 'center' },
        { key: 'price', label: 'Price', width: usableWidth - 403, align: 'right' },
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

  const bottomLimit = () => doc.page.height - doc.page.margins.bottom - 22;
  let y = doc.y;
  const showSectionHeaders = sections.length > 1 || sections[0].displayOrder !== null;

  if (totalOrders === 0) {
    y = drawHeader(y);
    doc.rect(left, y, usableWidth, 34).strokeColor('#e2e8f0').stroke();
    doc
      .fillColor('#667386')
      .font('Helvetica')
      .fontSize(10)
      .text('No orders matched the selected export filters.', left + 10, y + 11, {
        width: usableWidth - 20,
        align: 'center',
      });
  } else {
    for (let sIdx = 0; sIdx < sections.length; sIdx++) {
      const section = sections[sIdx];
      if (section.rows.length === 0 && sections.length > 1) continue;

      if (showSectionHeaders) {
        const minSectionSpace = 24 + 24 + 24; // section banner + table header + at least 1 row
        if (y + minSectionSpace > bottomLimit()) {
          doc.addPage();
          y = doc.page.margins.top;
        }
        const orderLabel =
          section.displayOrder !== null ? `Display Order #${section.displayOrder} — ` : '';
        doc.save();
        doc.rect(left, y, usableWidth, 24).fill('#e6f4f6');
        doc
          .fillColor('#087e8b')
          .font('Helvetica-Bold')
          .fontSize(10.5)
          .text(
            `${orderLabel}${section.title} (${section.rows.length} ${section.rows.length === 1 ? 'order' : 'orders'})`,
            left + 8,
            y + 6,
            { width: usableWidth - 16, lineBreak: false },
          );
        doc.restore();
        y += 26;
      }

      y = drawHeader(y);

      section.rows.forEach((row, idx) => {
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
                : col.key === 'price'
                  ? row.price != null
                    ? `${row.price.toLocaleString()} ETB`
                    : 'Not recorded'
                  : row[col.key] || '-';
          doc.text(value, x + 6, y + 6, {
            width: col.width - 12,
            align: col.align ?? 'left',
          });
          x += col.width;
        }

        y += rowHeight;
      });

      y += 12;
    }
  }

  const range = doc.bufferedPageRange();
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    doc
      .fillColor('#8591a2')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `HUMSJ T-Shirt Orders  •  Page ${i + 1} of ${range.count}`,
        left,
        doc.page.height - doc.page.margins.bottom + 6,
        { width: usableWidth, align: 'right', lineBreak: false },
      );
  }

  doc.end();
  return done;
}
