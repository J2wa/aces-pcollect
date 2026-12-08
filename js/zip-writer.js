import { crc32, crc32Byte, randomBytes, utf8Encode } from './crypto-utils.js';

// Pure-JS ZIP 2.0 archive builder using Store (method 0) so raw JPEG bytes remain untouched.
// Supports optional standard ZipCrypto (PKWARE) encryption.

function toDosTimeDate(dateInput) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
  const year = Math.max(1980, d.getFullYear());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function zipCryptoEncrypt(payloadBytes, entryCrc32, passwordBytes) {
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;

  const updateKeys = (b) => {
    k0 = crc32Byte(k0, b);
    k1 = (k1 + (k0 & 0xff)) >>> 0;
    k1 = (Math.imul(k1, 134775813) + 1) >>> 0;
    k2 = crc32Byte(k2, (k1 >>> 24) & 0xff);
  };

  const decryptByte = () => {
    const temp = (k2 | 2) & 0xffff;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };

  for (let i = 0; i < passwordBytes.length; i++) {
    updateKeys(passwordBytes[i]);
  }

  // 12-byte PKWARE encryption header: 11 random bytes + high byte of CRC-32
  const header = randomBytes(12);
  header[11] = (entryCrc32 >>> 24) & 0xff;

  const out = new Uint8Array(12 + payloadBytes.length);

  for (let i = 0; i < 12; i++) {
    const p = header[i];
    const t = decryptByte();
    updateKeys(p);
    out[i] = p ^ t;
  }

  for (let i = 0; i < payloadBytes.length; i++) {
    const p = payloadBytes[i];
    const t = decryptByte();
    updateKeys(p);
    out[12 + i] = p ^ t;
  }

  return out;
}

export class ZipWriter {
  constructor() {
    this.entries = [];
  }

  addFile(filePath, data, options = {}) {
    const normalizedPath = String(filePath)
      .replace(/\\/g, '/')
      .replace(/^\/+/, '');
    const bytes = data instanceof Uint8Array
      ? data
      : new Uint8Array(data instanceof ArrayBuffer ? data : utf8Encode(String(data)));

    const { dosTime, dosDate } = toDosTimeDate(options.date);
    const fileCrc = crc32(bytes);

    this.entries.push({
      name: normalizedPath,
      nameBytes: utf8Encode(normalizedPath),
      data: bytes,
      crc: fileCrc,
      dosTime,
      dosDate
    });
  }

  buildChunks(options = {}) {
    const password = typeof options.password === 'string' ? options.password : '';
    const useEncryption = password.length > 0;
    const passwordBytes = useEncryption ? utf8Encode(password) : null;

    const chunks = [];
    const centralDirRecords = [];
    let offset = 0;

    for (const entry of this.entries) {
      const gpFlag = 0x0800 | (useEncryption ? 0x0001 : 0x0000); // UTF-8 + optional encryption
      const payload = useEncryption
        ? zipCryptoEncrypt(entry.data, entry.crc, passwordBytes)
        : entry.data;
      const compressedSize = payload.length;
      const uncompressedSize = entry.data.length;

      // Local File Header (30 bytes + filename)
      const lfh = new Uint8Array(30 + entry.nameBytes.length);
      const lfhDv = new DataView(lfh.buffer);
      lfhDv.setUint32(0, 0x04034b50, true); // signature
      lfhDv.setUint16(4, 20, true);         // version needed (2.0)
      lfhDv.setUint16(6, gpFlag, true);     // general purpose bit flag
      lfhDv.setUint16(8, 0, true);          // compression method: 0 (Store)
      lfhDv.setUint16(10, entry.dosTime, true);
      lfhDv.setUint16(12, entry.dosDate, true);
      lfhDv.setUint32(14, entry.crc, true);
      lfhDv.setUint32(18, compressedSize, true);
      lfhDv.setUint32(22, uncompressedSize, true);
      lfhDv.setUint16(26, entry.nameBytes.length, true);
      lfhDv.setUint16(28, 0, true);         // extra field length
      lfh.set(entry.nameBytes, 30);

      chunks.push(lfh, payload);

      // Central Directory Header (46 bytes + filename)
      const cdh = new Uint8Array(46 + entry.nameBytes.length);
      const cdhDv = new DataView(cdh.buffer);
      cdhDv.setUint32(0, 0x02014b50, true); // signature
      cdhDv.setUint16(4, 20, true);         // version made by
      cdhDv.setUint16(6, 20, true);         // version needed
      cdhDv.setUint16(8, gpFlag, true);
      cdhDv.setUint16(10, 0, true);         // method: 0 (Store)
      cdhDv.setUint16(12, entry.dosTime, true);
      cdhDv.setUint16(14, entry.dosDate, true);
      cdhDv.setUint32(16, entry.crc, true);
      cdhDv.setUint32(20, compressedSize, true);
      cdhDv.setUint32(24, uncompressedSize, true);
      cdhDv.setUint16(28, entry.nameBytes.length, true);
      cdhDv.setUint16(30, 0, true);         // extra len
      cdhDv.setUint16(32, 0, true);         // comment len
      cdhDv.setUint16(34, 0, true);         // disk number start
      cdhDv.setUint16(36, 0, true);         // internal attrs
      cdhDv.setUint32(38, 0, true);         // external attrs
      cdhDv.setUint32(42, offset, true);    // local header offset
      cdh.set(entry.nameBytes, 46);

      centralDirRecords.push(cdh);
      offset += lfh.length + payload.length;
    }

    const cdOffset = offset;
    let cdSize = 0;
    for (const rec of centralDirRecords) {
      chunks.push(rec);
      cdSize += rec.length;
    }

    // End of Central Directory Record (22 bytes)
    const eocd = new Uint8Array(22);
    const eocdDv = new DataView(eocd.buffer);
    eocdDv.setUint32(0, 0x06054b50, true);
    eocdDv.setUint16(4, 0, true);
    eocdDv.setUint16(6, 0, true);
    eocdDv.setUint16(8, this.entries.length, true);
    eocdDv.setUint16(10, this.entries.length, true);
    eocdDv.setUint32(12, cdSize, true);
    eocdDv.setUint32(16, cdOffset, true);
    eocdDv.setUint16(20, 0, true);
    chunks.push(eocd);

    return chunks;
  }

  toUint8Array(options = {}) {
    const chunks = this.buildChunks(options);
    const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
    const out = new Uint8Array(totalLength);
    let pos = 0;
    for (const c of chunks) {
      out.set(c, pos);
      pos += c.length;
    }
    return out;
  }

  toBlob(options = {}) {
    return new Blob(this.buildChunks(options), { type: 'application/zip' });
  }
}

function zipCryptoDecrypt(encryptedBytes, expectedCrc32, passwordBytes) {
  if (encryptedBytes.length < 12) {
    throw new Error('Encrypted entry header too short.');
  }
  let k0 = 0x12345678;
  let k1 = 0x23456789;
  let k2 = 0x34567890;

  const updateKeys = (b) => {
    k0 = crc32Byte(k0, b);
    k1 = (k1 + (k0 & 0xff)) >>> 0;
    k1 = (Math.imul(k1, 134775813) + 1) >>> 0;
    k2 = crc32Byte(k2, (k1 >>> 24) & 0xff);
  };

  const decryptByte = () => {
    const temp = (k2 | 2) & 0xffff;
    return (Math.imul(temp, temp ^ 1) >>> 8) & 0xff;
  };

  for (let i = 0; i < passwordBytes.length; i++) {
    updateKeys(passwordBytes[i]);
  }

  let checkByte = 0;
  for (let i = 0; i < 12; i++) {
    const c = encryptedBytes[i];
    const p = c ^ decryptByte();
    updateKeys(p);
    if (i === 11) checkByte = p;
  }

  const expectedCheck = (expectedCrc32 >>> 24) & 0xff;
  if (checkByte !== expectedCheck) {
    throw new Error('ZIP password mismatch or corrupted ZipCrypto header.');
  }

  const out = new Uint8Array(encryptedBytes.length - 12);
  for (let i = 12; i < encryptedBytes.length; i++) {
    const p = encryptedBytes[i] ^ decryptByte();
    updateKeys(p);
    out[i - 12] = p;
  }
  return out;
}

export function readStoreZipEntries(input, password = '') {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8') : null;

  let eocdOffset = -1;
  const minScan = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= minScan; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP: End of Central Directory not found.');
  }

  const totalEntries = dv.getUint16(eocdOffset + 10, true);
  const cdOffset = dv.getUint32(eocdOffset + 16, true);
  const passwordBytes = password ? utf8Encode(password) : null;

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > bytes.length || dv.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP Central Directory header.');
    }
    const gpFlag = dv.getUint16(pos + 8, true);
    const method = dv.getUint16(pos + 10, true);
    const expectedCrc = dv.getUint32(pos + 16, true);
    const compSize = dv.getUint32(pos + 20, true);
    const nameLen = dv.getUint16(pos + 28, true);
    const extraLen = dv.getUint16(pos + 30, true);
    const commentLen = dv.getUint16(pos + 32, true);
    const localHeaderOffset = dv.getUint32(pos + 42, true);

    const nameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen);
    const name = dec
      ? dec.decode(nameBytes)
      : Array.from(nameBytes, (b) => String.fromCharCode(b)).join('');

    pos += 46 + nameLen + extraLen + commentLen;

    if (dv.getUint32(localHeaderOffset, true) !== 0x04034b50) {
      throw new Error(`Invalid local file header for ${name}`);
    }
    const lfhNameLen = dv.getUint16(localHeaderOffset + 26, true);
    const lfhExtraLen = dv.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + lfhNameLen + lfhExtraLen;
    const rawSlice = bytes.subarray(dataStart, dataStart + compSize);

    const isEncrypted = Boolean(gpFlag & 0x0001);
    let data = null;
    if (method === 0) {
      if (isEncrypted) {
        if (!passwordBytes) {
          throw new Error(`ZIP entry ${name} is encrypted and requires a password.`);
        }
        data = zipCryptoDecrypt(rawSlice, expectedCrc, passwordBytes);
      } else {
        data = rawSlice.slice();
      }
      const actualCrc = crc32(data);
      if (actualCrc !== expectedCrc) {
        throw new Error(`CRC-32 mismatch for ${name}.`);
      }
    }

    entries.push({
      name,
      method,
      encrypted: isEncrypted,
      crc: expectedCrc,
      compressedSize: compSize,
      data
    });
  }

  return entries;
}

