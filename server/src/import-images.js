import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, initDb } from './db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const IMG_DIR = path.resolve(process.env.IMG_DIR || path.resolve(__dirname, '../../../app/cache/img'));

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg']);

function parseFileName(fileName) {
  const ext = path.extname(fileName).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) return null;
  const base = fileName.slice(0, -ext.length);
  const parts = base.split('-');
  // expected: char-style-author-dynasty-source (5). Some have trailing -2 etc; join extras into source.
  if (parts.length < 5) return null;
  const [char, style, author, dynasty, ...rest] = parts;
  const source_title = rest.join('-') || '未知来源';
  return { char, style, author, dynasty, source_title, file_name: fileName, rel_path: fileName };
}

function main() {
  initDb();
  if (!fs.existsSync(IMG_DIR)) {
    console.error('IMG_DIR not found:', IMG_DIR);
    process.exit(1);
  }
  const files = fs.readdirSync(IMG_DIR).filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase()));
  console.log('Found image files:', files.length, 'in', IMG_DIR);

  const insertChar = db.prepare('INSERT OR IGNORE INTO characters(char) VALUES (?)');
  const getChar = db.prepare('SELECT id, char FROM characters WHERE char=?');
  const insertImg = db.prepare(`INSERT INTO images(char_id,char,style,author,dynasty,source_title,file_name,rel_path)
    VALUES (?,?,?,?,?,?,?,?)`);
  const existsImg = db.prepare('SELECT id FROM images WHERE file_name=?');

  let insertedImages = 0, skipped = 0, bad = 0;
  const seenChars = new Set();

  const batchSize = 2000;
  for (let i = 0; i < files.length; i += batchSize) {
    const batch = files.slice(i, i + batchSize);
    db.exec('BEGIN');
    try {
      for (const f of batch) {
        const p = parseFileName(f);
        if (!p) { bad++; continue; }
        if (existsImg.get(f)) { skipped++; continue; }
        insertChar.run(p.char);
        const row = getChar.get(p.char);
        if (!row) { bad++; continue; }
        insertImg.run(row.id, p.char, p.style, p.author, p.dynasty, p.source_title, p.file_name, p.rel_path);
        insertedImages++;
        seenChars.add(p.char);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    console.log(`... processed ${Math.min(i + batchSize, files.length)}/${files.length}`);
  }

  const charCount = db.prepare('SELECT COUNT(*) as c FROM characters').get().c;
  const imgCount = db.prepare('SELECT COUNT(*) as c FROM images').get().c;
  console.log(JSON.stringify({ insertedImages, skipped, bad, charCount, imgCount, imgDir: IMG_DIR }, null, 2));
}

main();
