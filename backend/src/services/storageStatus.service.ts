import mongoose from 'mongoose';
import { Article } from '../models/Article.model.js';
import { SecurityLog } from '../models/SecurityLog.model.js';

export interface StorageStatusResult {
  mongo: {
    usedBytes: number;
    dataBytes: number;
    limitBytes: number;
    percent: number;
  };
  cloudinary: {
    configured: boolean;
    usedBytes?: number;
    limitBytes?: number;
    resources?: number;
  };
  cleanupCounts?: {
    trashedArticles: number;
    oldArticles90d: number;
    securityLogsCount: number;
  };
}

/**
 * Computes live MongoDB Atlas (512MB) and optional Cloudinary storage usage.
 * Keeps read-only Admin view free of governance counts when includeCleanupCounts is false.
 */
export async function getStorageStatus(includeCleanupCounts = false): Promise<StorageStatusResult> {
  const db = mongoose.connection.db;
  const mongoLimitBytes = 512 * 1024 * 1024;
  let mongoUsedBytes = 0;
  let mongoDataBytes = 0;

  if (db) {
    const stats = await db.stats();
    mongoDataBytes = Number(stats.dataSize || 0);
    mongoUsedBytes = Number(stats.storageSize || 0) + Number(stats.indexSize || 0);
  }

  let cloudinary: StorageStatusResult['cloudinary'] = {
    configured: Boolean(
      process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
    )
  };

  if (cloudinary.configured) {
    try {
      const cloudName = process.env.CLOUDINARY_CLOUD_NAME!.trim();
      const auth = Buffer.from(
        `${process.env.CLOUDINARY_API_KEY!.trim()}:${process.env.CLOUDINARY_API_SECRET!.trim()}`
      ).toString('base64');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const cRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/usage`, {
        headers: { Authorization: `Basic ${auth}` },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (cRes.ok) {
        const cData: any = await cRes.json();
        cloudinary = {
          configured: true,
          usedBytes: Number(cData?.storage?.usage || 0),
          limitBytes: Number(cData?.storage?.limit || 25 * 1024 * 1024 * 1024),
          resources: Number(cData?.resources || 0)
        };
      }
    } catch {
      // Ignore transient Cloudinary usage API timeout
    }
  }

  const result: StorageStatusResult = {
    mongo: {
      usedBytes: mongoUsedBytes,
      dataBytes: mongoDataBytes,
      limitBytes: mongoLimitBytes,
      percent: Math.min(100, Number(((mongoUsedBytes / mongoLimitBytes) * 100).toFixed(2)))
    },
    cloudinary
  };

  if (includeCleanupCounts) {
    const ninetyDaysAgo = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
    const [trashedArticles, oldArticles90d, securityLogsCount] = await Promise.all([
      Article.countDocuments({ deletedAt: { $ne: null } }),
      Article.countDocuments({
        deletedAt: null,
        isFeatured: { $ne: true },
        isBreaking: { $ne: true },
        publishedAt: { $lt: ninetyDaysAgo }
      }),
      SecurityLog.countDocuments()
    ]);
    result.cleanupCounts = { trashedArticles, oldArticles90d, securityLogsCount };
  }

  return result;
}
