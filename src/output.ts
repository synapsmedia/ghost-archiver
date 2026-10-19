import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream } from 'node:stream/web';
import type { ArchivePath } from './site.js';

export interface WrittenFile {
  /** Path of the file inside the archive, percent-encoded like a URL path. */
  path: ArchivePath;
  size: number;
  contentType: string;
}

/** Writes files into the output directory and remembers what it wrote, for the manifest. */
export class Output {
  readonly files = new Map<ArchivePath, WrittenFile>();

  constructor(readonly dir: string) {}

  /** The output directory must not exist yet or be empty, so nothing stale ends up in an archive. */
  async prepare(): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const entries = await fs.readdir(this.dir);
    if (entries.length > 0) {
      throw new Error(`Output directory ${this.dir} is not empty`);
    }
  }

  async write(file: ArchivePath, data: string | Buffer, contentType: string): Promise<void> {
    const target = this.resolve(file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
    this.files.set(file, { path: file, size: Buffer.byteLength(data), contentType });
  }

  async writeStream(file: ArchivePath, body: ReadableStream<Uint8Array>, contentType: string): Promise<void> {
    const target = this.resolve(file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    let size = 0;
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        callback(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(body), counter, createWriteStream(target));
    this.files.set(file, { path: file, size, contentType });
  }

  /** Copies a local file into the archive. */
  async copyFile(source: string, file: ArchivePath, contentType: string): Promise<void> {
    const target = this.resolve(file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target);
    const { size } = await fs.stat(target);
    this.files.set(file, { path: file, size, contentType });
  }

  /** Records files written by another tool (Pagefind) under `dir`. */
  async adopt(dir: ArchivePath, contentTypeFor: (file: string) => string): Promise<void> {
    const root = this.resolve(dir);
    for (const entry of await fs.readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const absolute = path.join(entry.parentPath, entry.name);
      const rel = path.relative(this.dir, absolute).split(path.sep).map(encodeURIComponent).join('/');
      const { size } = await fs.stat(absolute);
      this.files.set(rel, { path: rel, size, contentType: contentTypeFor(entry.name) });
    }
  }

  async sha256(file: ArchivePath): Promise<string> {
    const hash = createHash('sha256');
    await pipeline(createReadStream(this.resolve(file)), hash);
    return hash.digest('hex');
  }

  /** Filesystem path for an archive path. Rejects anything that would escape the output directory. */
  resolve(file: ArchivePath): string {
    const segments = file.split('/').map((segment) => decodeURIComponent(segment));
    if (
      segments.some((s) => s === '..' || s === '.' || s.includes('/') || s.includes('\\') || s.includes('\0'))
    ) {
      throw new Error(`Refusing to write unsafe path ${file}`);
    }
    return path.join(this.dir, ...segments);
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.json': 'application/json',
  '.map': 'application/json',
  '.html': 'text/html',
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.pdf': 'application/pdf',
};

/** Content type from a file name, for files that didn't come with one. */
export function contentTypeFor(name: string): string {
  return CONTENT_TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
}
