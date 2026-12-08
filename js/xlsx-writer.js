import { DEVICE_REGISTER_HEADERS, IMAGES_SHEET_HEADERS } from './constants.js';
import { ZipWriter } from './zip-writer.js';

function escapeXml(value) {
  const str = String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexToLetter(idx) {
  let n = idx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildWorksheetXml({ headers, rows, colWidths, warningCellPredicate }) {
  const colXml = headers
    .map((_, idx) => {
      const width = colWidths[idx] || 18;
      return `<col min="${idx + 1}" max="${idx + 1}" width="${width}" customWidth="1"/>`;
    })
    .join('');

  const totalRows = rows.length + 1;
  const lastCol = colIndexToLetter(headers.length - 1);
  const dimensionRef = `A1:${lastCol}${totalRows}`;

  const headerCells = headers
    .map((h, cIdx) => {
      const ref = `${colIndexToLetter(cIdx)}1`;
      return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXml(h)}</t></is></c>`;
    })
    .join('');

  const bodyRowsXml = rows
    .map((row, rIdx) => {
      const excelRow = rIdx + 2;
      const cells = headers
        .map((_, cIdx) => {
          const ref = `${colIndexToLetter(cIdx)}${excelRow}`;
          const rawVal = row[cIdx] ?? '';
          const styleId = warningCellPredicate && warningCellPredicate(rawVal, cIdx, row) ? 2 : 0;
          return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escapeXml(rawVal)}</t></is></c>`;
        })
        .join('');
      return `<row r="${excelRow}">${cells}</row>`;
    })
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<dimension ref="${dimensionRef}"/>` +
    '<sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' +
    '</sheetView></sheetViews>' +
    '<sheetFormatPr defaultRowHeight="18"/>' +
    `<cols>${colXml}</cols>` +
    '<sheetData>' +
    `<row r="1" ht="22" customHeight="1">${headerCells}</row>` +
    bodyRowsXml +
    '</sheetData>' +
    `<autoFilter ref="${dimensionRef}"/>` +
    '</worksheet>'
  );
}

export function buildDeliveryManifestXlsx({ imageRows = [], devices = [] }) {
  const imageColWidths = [
    10, // Set ID
    42, // Relative File Path
    30, // File Name
    11, // True/False
    16, // Image Type
    15, // Bokeh Strength
    14, // Bokeh Source
    17, // Subject Category
    17, // Lighting Category
    10, // Device ID
    22, // Device Model
    12, // Aperture
    14, // Exposure Time
    10, // ISO
    14, // Focal Length
    21, // Capture Time
    13, // EXIF Status
    17, // Borderline Review
    17, // QC Status
    30  // QC Notes
  ];

  const deviceRows = (devices || []).map((d) => [
    d.deviceId || '',
    d.manufacturer || '',
    d.model || ''
  ]);
  const deviceColWidths = [14, 22, 28];

  const contentTypesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
    '</Types>';

  const rootRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  const workbookXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' +
    '<sheet name="Images" sheetId="1" r:id="rId1"/>' +
    '<sheet name="Device_Register" sheetId="2" r:id="rId2"/>' +
    '</sheets>' +
    '</workbook>';

  const workbookRelsXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
    '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';

  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<fonts count="3">' +
    '<font><sz val="11"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>' +
    '<font><b/><sz val="11"/><color rgb="FF92400E"/><name val="Calibri"/></font>' +
    '</fonts>' +
    '<fills count="4">' +
    '<fill><patternFill patternType="none"/></fill>' +
    '<fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1E293B"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>' +
    '</fills>' +
    '<borders count="2">' +
    '<border><left/><right/><top/><bottom/><diagonal/></border>' +
    '<border>' +
    '<left style="thin"><color rgb="FFE2E8F0"/></left>' +
    '<right style="thin"><color rgb="FFE2E8F0"/></right>' +
    '<top style="thin"><color rgb="FFE2E8F0"/></top>' +
    '<bottom style="thin"><color rgb="FFE2E8F0"/></bottom>' +
    '<diagonal/>' +
    '</border>' +
    '</borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' +
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>' +
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>' +
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
    '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
    '</styleSheet>';

  const sheet1Xml = buildWorksheetXml({
    headers: IMAGES_SHEET_HEADERS,
    rows: imageRows,
    colWidths: imageColWidths,
    warningCellPredicate: (val, cIdx) => {
      if (cIdx >= 11 && cIdx <= 16 && (val === 'Missing' || val === 'Partial' || val === 'HEIC')) {
        return true;
      }
      if (cIdx === 18 && val === 'Needs Re-shoot') {
        return true;
      }
      return false;
    }
  });

  const sheet2Xml = buildWorksheetXml({
    headers: DEVICE_REGISTER_HEADERS,
    rows: deviceRows,
    colWidths: deviceColWidths
  });

  const zip = new ZipWriter();
  zip.addFile('[Content_Types].xml', contentTypesXml);
  zip.addFile('_rels/.rels', rootRelsXml);
  zip.addFile('xl/workbook.xml', workbookXml);
  zip.addFile('xl/_rels/workbook.xml.rels', workbookRelsXml);
  zip.addFile('xl/styles.xml', stylesXml);
  zip.addFile('xl/worksheets/sheet1.xml', sheet1Xml);
  zip.addFile('xl/worksheets/sheet2.xml', sheet2Xml);

  return zip.toUint8Array();
}
