import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { promises as fs } from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { quotaError } from '../common/quota';
import { readEffectiveSettings } from '../settings/settings.store';
import { objectPath } from './storage-name';

/** Desktop edition: the same methods as the S3 service it replaces, on a local folder. */
@Injectable()
export class StorageService {
  private readonly root: string;
  private used: { bytes: number; at: number } | null = null;

  constructor(configService: ConfigService, private prisma: PrismaService) {
    const dir = configService.get<string>('PMIS_FILES_DIR');
    if (!dir) throw new Error('PMIS_FILES_DIR must be set');
    this.root = path.resolve(dir);
  }

  async healthCheck(): Promise<{ reachable: boolean; bucket: string; endpoint: string; port: number }> {
    const reachable = await fs.mkdir(this.root, { recursive: true }).then(() => true, () => false);
    return { reachable, bucket: 'local', endpoint: this.root, port: 0 };
  }

  resetUsage() {
    this.used = null;
  }

  private async assertRoomFor(extraBytes: number) {
    const quotaMb = (await readEffectiveSettings(this.prisma)).settings.system.totalStorageQuotaMb;
    if (!this.used || Date.now() - this.used.at > 60_000) this.used = { bytes: await this.getUsedBytes(), at: Date.now() };
    if (this.used.bytes + extraBytes > quotaMb * 1024 * 1024) throw quotaError('storage', this.used.bytes / (1024 * 1024), quotaMb);
  }

  async uploadFile(objectName: string, buffer: Buffer, _contentType: string): Promise<string> {
    await this.assertRoomFor(buffer.length);
    const file = objectPath(this.root, objectName);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buffer);
    if (this.used) this.used.bytes += buffer.length;
    return objectName;
  }

  async getFile(objectName: string): Promise<Buffer> {
    return fs.readFile(objectPath(this.root, objectName));
  }

  async deleteFile(objectName: string): Promise<void> {
    await fs.rm(objectPath(this.root, objectName), { force: true });
  }

  getPresignedUrl(_objectName: string, _expirySeconds = 3600, _downloadFileName?: string): Promise<string> {
    return Promise.reject(new Error('Presigned URLs do not exist in the desktop edition'));
  }

  async getUsedBytes(): Promise<number> {
    const walk = async (dir: string): Promise<number> => {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch((e) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      let total = 0;
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        total += entry.isDirectory() ? await walk(full) : (await fs.stat(full)).size;
      }
      return total;
    };
    return walk(this.root);
  }
}
