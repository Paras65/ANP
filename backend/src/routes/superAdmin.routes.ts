import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { Article } from '../models/Article.model.js';
import { Video } from '../models/Video.model.js';
import { Reel } from '../models/Reel.model.js';
import { MandiRate } from '../models/MandiRate.model.js';
import { User } from '../models/User.model.js';
import { SecurityLog } from '../models/SecurityLog.model.js';
import { Setting } from '../models/Setting.model.js';
import { BackupSnapshot } from '../models/BackupSnapshot.model.js';
import { authLimiter, contentCreationLimiter } from '../middleware/rateLimiter.middleware.js';
import { requireSuperAdminAuth } from '../middleware/auth.middleware.js';
import { getJwtSecret, getPinDigest, getClientIp } from '../utils/jwtSecret.js';
import { 
  getSecurityDashboardStats, 
  clearSecurityLogs, 
  recordSecurityIncident 
} from '../services/securityAudit.service.js';
import { TwoFactorService } from '../services/twoFactor.service.js';
import { 
  generateFullDatabaseSnapshot, 
  createInternalSnapshot, 
  restoreDatabaseFromSnapshot 
} from '../services/backup.service.js';

const router = Router();

function generateSuperAdminJwt(): string {
  const activePin = process.env.SUPER_ADMIN_PIN?.trim() || '';
  return jwt.sign(
    {
      role: 'super_admin',
      level: 'root',
      desk: 'security_governance',
      ...(activePin ? { pinDigest: getPinDigest(activePin) } : {})
    },
    getJwtSecret(),
    { expiresIn: '4h' }
  );
}

// 1. GET /api/super-admin/auth/status - Check if SUPER_ADMIN_PIN is configured in ENV
router.get('/auth/status', async (_req: Request, res: Response) => {
  const isConfigured = Boolean(process.env.SUPER_ADMIN_PIN && process.env.SUPER_ADMIN_PIN.trim());
  res.json({ success: true, isConfigured });
});

// 2. POST /api/super-admin/auth/login - Super Admin Authentication (STRICTLY against process.env.SUPER_ADMIN_PIN)
router.post('/auth/login', authLimiter, async (req: Request, res: Response) => {
  try {
    const { pin } = req.body;
    if (!pin) {
      return res.status(400).json({ success: false, message: 'मास्टर पिन आवश्यक है' });
    }

    const expectedMasterPin = process.env.SUPER_ADMIN_PIN?.trim();

    if (!expectedMasterPin) {
      return res.status(503).json({ 
        success: false, 
        message: 'सर्वर सुरक्षा अलर्ट: सुपर एडमिन पिन सर्वर एनवायरनमेंट (SUPER_ADMIN_PIN) में सेट नहीं है।' 
      });
    }

    // Cryptographic constant-time comparison against environment variable
    const jwtSecret = getJwtSecret();
    const bufInput = Buffer.from(crypto.createHmac('sha256', jwtSecret).update(`super_admin:${String(pin).trim()}`).digest('hex'));
    const bufExpected = Buffer.from(crypto.createHmac('sha256', jwtSecret).update(`super_admin:${expectedMasterPin}`).digest('hex'));
    const isMatch = bufInput.length === bufExpected.length && crypto.timingSafeEqual(bufInput, bufExpected);

    if (isMatch) {
      // Check if 2FA is active on Super Admin (DRY TwoFactorService)
      const twoFactorStatus = await TwoFactorService.getStatus('super_admin_2fa');
      if (twoFactorStatus.enabled) {
        const tempToken = jwt.sign(
          { role: 'super_admin_temp_2fa', desk: 'security_governance' },
          jwtSecret,
          { expiresIn: '5m' }
        );
        return res.json({
          success: true,
          require2FA: true,
          tempToken,
          message: 'मास्टर पिन सत्यापित। कृपया 6-अंकों का 2FA (Google Authenticator) कोड या आपातकालीन बैकअप कोड दर्ज करें।'
        });
      }

      return res.json({ 
        success: true, 
        message: 'सुपर एडमिन प्रमाणीकरण सफल (Root Access Granted via ENV)',
        token: generateSuperAdminJwt()
      });
    } else {
      const clientIp = getClientIp(req);
      const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

      recordSecurityIncident({
        eventType: 'SUPER_ADMIN_PIN_FAILED',
        severity: 'CRITICAL',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/super-admin/auth/login',
        statusCode: 401,
        message: 'सुपर एडमिन लॉगिन पर गलत मास्टर पिन का प्रयास दर्ज किया गया'
      });

      return res.status(401).json({ success: false, message: 'गलत सुपर एडमिन मास्टर पिन दर्ज किया गया' });
    }
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 2b. POST /api/super-admin/auth/verify-2fa - Step 2 TOTP / Emergency Backup Code Verification
router.post('/auth/verify-2fa', authLimiter, async (req: Request, res: Response) => {
  try {
    const { tempToken, code } = req.body;
    if (!tempToken || !code) {
      return res.status(400).json({ success: false, message: 'टोकन और 2FA कोड आवश्यक हैं' });
    }

    let decoded: any;
    try {
      decoded = jwt.verify(tempToken, getJwtSecret(), { algorithms: ['HS256'] });
      if (decoded.role !== 'super_admin_temp_2fa') throw new Error('Invalid token');
    } catch {
      return res.status(401).json({ success: false, message: '2FA सत्र समाप्त या अमान्य है। कृपया पुनः मास्टर पिन दर्ज करें।' });
    }

    const verifyResult = await TwoFactorService.verifyCodeOrBackup('super_admin_2fa', code);
    if (!verifyResult.valid) {
      return res.status(401).json({ success: false, message: verifyResult.message || 'अमान्य 2FA कोड या समाप्त बैकअप कोड' });
    }

    if (verifyResult.isBackupCode) {
      recordSecurityIncident({
        eventType: 'EMERGENCY_BACKUP_CODE_USED',
        severity: 'MEDIUM',
        ip: getClientIp(req),
        message: `सुपर एडमिन द्वारा आपातकालीन बैकअप कोड का उपयोग किया गया। शेष कोड: ${verifyResult.remainingBackupCodes}`
      });

      return res.json({
        success: true,
        message: `आपातकालीन बैकअप कोड स्वीकृत! शेष बैकअप कोड: ${verifyResult.remainingBackupCodes}`,
        token: generateSuperAdminJwt(),
        backupCodeUsed: true,
        remainingBackupCodes: verifyResult.remainingBackupCodes
      });
    }

    return res.json({
      success: true,
      message: '2FA सत्यापन सफल! स्वागत है।',
      token: generateSuperAdminJwt()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. GET /api/super-admin/security/stats - Live Security Telemetry & Incidents (Protected by requireSuperAdminAuth)
router.get('/security/stats', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const stats = await getSecurityDashboardStats();
    res.json({ success: true, data: stats });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. DELETE /api/super-admin/security/logs - Super Admin Flush Security Incident Logs
router.delete('/security/logs', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const deletedCount = await clearSecurityLogs();
    res.json({ 
      success: true, 
      message: `सफलतापूर्वक ${deletedCount} सुरक्षा लॉग साफ़ कर दिए गए।`,
      deletedCount 
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. POST /api/super-admin/security/test-probe - Test Security Incident Probe
router.post('/security/test-probe', requireSuperAdminAuth, async (req: Request, res: Response) => {
  try {
    const clientIp = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

    recordSecurityIncident({
      eventType: 'SECURITY_AUDIT_PROBE',
      severity: 'LOW',
      ip: clientIp,
      userAgent,
      method: 'POST',
      path: '/api/super-admin/security/test-probe',
      statusCode: 200,
      message: 'सुपर एडमिन द्वारा सुरक्षा मॉनिटर टेस्ट प्रोब निष्पादित किया गया (Super Admin Root Probe)'
    });

    res.json({ success: true, message: 'सुरक्षा टेस्ट प्रोब सफलतापूर्वक रिकॉर्ड किया गया!' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. GET /api/super-admin/database/overview - Storage & Document Counts Across MongoDB Atlas
router.get('/database/overview', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const [
      articlesCount,
      videosCount,
      reelsCount,
      mandiCount,
      usersCount,
      securityLogsCount
    ] = await Promise.all([
      Article.countDocuments({ deletedAt: null }),
      Video.countDocuments(),
      Reel.countDocuments(),
      MandiRate.countDocuments(),
      User.countDocuments(),
      SecurityLog.countDocuments()
    ]);

    // Approximate storage estimation
    const estimatedDocBytes = (articlesCount * 2500) + (videosCount * 800) + (reelsCount * 600) + (mandiCount * 200) + (securityLogsCount * 400);
    const estimatedMB = Number((estimatedDocBytes / 1024 / 1024).toFixed(2));

    res.json({
      success: true,
      data: {
        collections: {
          articles: articlesCount,
          videos: videosCount,
          reels: reelsCount,
          mandiRates: mandiCount,
          users: usersCount,
          securityLogs: securityLogsCount
        },
        storage: {
          tier: 'MongoDB Atlas M0 (Free)',
          totalLimitMB: 512,
          estimatedUsedMB: estimatedMB,
          safeCapacityPercent: Math.min(100, Math.round((estimatedMB / 512) * 100))
        }
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 7. GET /api/super-admin/2fa/status - Get current 2FA status & remaining recovery codes
router.get('/2fa/status', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const status = await TwoFactorService.getStatus('super_admin_2fa');
    res.json({
      success: true,
      data: status
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. POST /api/super-admin/2fa/setup - Generate fresh Base32 TOTP secret & 5 Emergency Offline Recovery Codes
router.post('/2fa/setup', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const data = await TwoFactorService.startSetup('super_admin_2fa_pending', 'super_admin');
    res.json({
      success: true,
      data
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. POST /api/super-admin/2fa/verify-and-enable - Verify test code & enable 2FA
router.post('/2fa/verify-and-enable', requireSuperAdminAuth, async (req: Request, res: Response) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, message: 'सत्यापन कोड आवश्यक है' });
    }

    const isValid = await TwoFactorService.verifyAndEnable('super_admin_2fa', 'super_admin_2fa_pending', code);
    if (!isValid) {
      return res.status(400).json({ success: false, message: 'अमान्य 6-अंकों का कोड। कृपया Authenticator ऐप का ताज़ा कोड दर्ज करें।' });
    }

    recordSecurityIncident({
      eventType: 'TWO_FACTOR_ENABLED',
      severity: 'CRITICAL',
      ip: getClientIp(req),
      message: 'सुपर एडमिन द्वारा बैंक-ग्रेड 2FA प्रमाणीकरण सक्रिय किया गया (RFC 6238 TOTP)'
    });

    res.json({ success: true, message: '🎉 2-फैक्टर ऑथेंटिकेशन (2FA) सफलतापूर्वक सक्रिय हो गया!' });
  } catch (err: any) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// 10. POST /api/super-admin/2fa/disable - Disable 2FA
router.post('/2fa/disable', requireSuperAdminAuth, async (req: Request, res: Response) => {
  try {
    await TwoFactorService.disable('super_admin_2fa');

    recordSecurityIncident({
      eventType: 'TWO_FACTOR_DISABLED',
      severity: 'CRITICAL',
      ip: getClientIp(req),
      message: 'सुपर एडमिन द्वारा 2FA सुरक्षा निष्क्रिय की गई'
    });

    res.json({ success: true, message: '2FA सुरक्षा सफलतापूर्वक निष्क्रिय कर दी गई।' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11. GET /api/super-admin/backup/export - Export Instant Full Database Snapshot JSON
router.get('/backup/export', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const snapshot = await generateFullDatabaseSnapshot();
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `anp-database-backup-${dateStr}.json`;

    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(JSON.stringify(snapshot, null, 2));
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 12. POST /api/super-admin/backup/restore - Restore Full Database Snapshot from JSON payload
router.post('/backup/restore', requireSuperAdminAuth, async (req: Request, res: Response) => {
  try {
    const payload = req.body;
    if (!payload || payload.app !== 'Ambition News Portal' || !payload.data) {
      return res.status(400).json({ 
        success: false, 
        message: 'अमान्य बैकअप फ़ाइल: यह Ambition News Portal का वैध स्नैपशॉट नहीं है।' 
      });
    }

    const stats = await restoreDatabaseFromSnapshot(payload);
    res.json({
      success: true,
      message: 'डेटाबेस सफलतापूर्वक स्नैपशॉट से पुनर्स्थापित (Restore) हो गया!',
      data: stats
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 13. GET /api/super-admin/backup/snapshots - List Automated & Manual Internal Snapshots
router.get('/backup/snapshots', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const snapshots = await BackupSnapshot.find()
      .select('name type counts totalRecords sizeBytes createdBy createdAt')
      .sort({ createdAt: -1 })
      .limit(14)
      .lean();

    res.json({ success: true, count: snapshots.length, data: snapshots });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 14. POST /api/super-admin/backup/snapshots/run - Trigger Instant Internal Snapshot Save
router.post('/backup/snapshots/run', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const today = new Date().toLocaleDateString('hi-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
    const snapshot = await createInternalSnapshot(`मैन्युअल स्नैपशॉट (${today})`, 'MANUAL_ON_DEMAND', 'super_admin');

    res.json({
      success: true,
      message: 'डेटाबेस स्नैपशॉट सफलतापूर्वक आंतरिक रूप से संग्रहीत हो गया!',
      data: {
        _id: snapshot._id,
        name: snapshot.name,
        totalRecords: snapshot.totalRecords,
        counts: snapshot.counts,
        sizeBytes: snapshot.sizeBytes,
        createdAt: snapshot.createdAt
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 15. POST /api/super-admin/backup/snapshots/:id/restore - Restore specific internal snapshot by ID
router.post('/backup/snapshots/:id/restore', requireSuperAdminAuth, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const doc = await BackupSnapshot.findById(id);
    if (!doc || !doc.payloadJson) {
      return res.status(404).json({ success: false, message: 'स्नैपशॉट नहीं मिला' });
    }

    const payload = JSON.parse(doc.payloadJson);
    const stats = await restoreDatabaseFromSnapshot(payload);

    res.json({
      success: true,
      message: `स्नैपशॉट '${doc.name}' से डेटाबेस सफलतापूर्वक पुनर्स्थापित हो गया!`,
      data: stats
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Helper: Best-effort cleanup of orphan Cloudinary images when articles are permanently purged
async function cleanupOrphanCloudinaryImages(coverUrls: string[]): Promise<void> {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim();
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim();
  if (!cloudName || !apiKey || !apiSecret || coverUrls.length === 0) return;

  const publicIds = Array.from(
    new Set(
      coverUrls
        .map((url) => {
          if (!url || !url.includes('res.cloudinary.com')) return null;
          const match = url.match(/\/upload\/(?:v\d+\/)?(ambition-news\/[^.?#]+)/);
          return match ? match[1] : null;
        })
        .filter((id): id is string => Boolean(id))
    )
  ).slice(0, 50);

  for (const publicId of publicIds) {
    try {
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = crypto
        .createHash('sha1')
        .update(`public_id=${publicId}&timestamp=${timestamp}${apiSecret}`)
        .digest('hex');

      const body = new URLSearchParams({
        public_id: publicId,
        api_key: apiKey,
        timestamp: String(timestamp),
        signature
      });

      await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
        method: 'POST',
        body
      });
    } catch {
      // Non-fatal
    }
  }
}

// 16. GET /api/super-admin/storage-status - Live MongoDB (512MB) & Cloudinary storage quota telemetry
router.get('/storage-status', requireSuperAdminAuth, async (_req: Request, res: Response) => {
  try {
    const db = mongoose.connection.db;
    const mongoLimitBytes = 512 * 1024 * 1024;
    let mongoUsedBytes = 0;
    let mongoDataBytes = 0;

    if (db) {
      const stats = await db.stats();
      mongoDataBytes = Number(stats.dataSize || 0);
      mongoUsedBytes = Number(stats.storageSize || 0) + Number(stats.indexSize || 0);
    }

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

    let cloudinary: { configured: boolean; usedBytes?: number; limitBytes?: number; resources?: number } = {
      configured: Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET)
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

    res.json({
      success: true,
      data: {
        mongo: {
          usedBytes: mongoUsedBytes,
          dataBytes: mongoDataBytes,
          limitBytes: mongoLimitBytes,
          percent: Math.min(100, Number(((mongoUsedBytes / mongoLimitBytes) * 100).toFixed(2)))
        },
        cloudinary,
        cleanupCounts: {
          trashedArticles,
          oldArticles90d,
          securityLogsCount
        }
      }
    });
  } catch (err: any) {
    res.status(500).json({ success: false, message: 'स्टोरेज स्थिति लोड करने में त्रुटि', error: err.message });
  }
});

// 17. POST /api/super-admin/cleanup-old - Safely purge trash, old articles, or old logs (Super Admin only)
router.post('/cleanup-old', requireSuperAdminAuth, contentCreationLimiter, async (req: Request, res: Response) => {
  try {
    const { action, daysOld = 90 } = req.body || {};
    const clientIp = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

    if (action === 'purge_trash') {
      const toDelete = await Article.find({ deletedAt: { $ne: null } }).select('coverImage').lean();
      const result = await Article.deleteMany({ deletedAt: { $ne: null } });
      cleanupOrphanCloudinaryImages(toDelete.map((a: any) => a.coverImage)).catch(() => {});

      recordSecurityIncident({
        eventType: 'SUPER_ADMIN_STORAGE_CLEANUP',
        severity: 'MEDIUM',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/super-admin/cleanup-old',
        statusCode: 200,
        message: `सुपर एडमिन द्वारा ट्रैश से ${result.deletedCount || 0} खबरें स्थायी रूप से हटाई गईं`
      });

      return res.json({
        success: true,
        deletedCount: result.deletedCount || 0,
        message: `🗑️ ट्रैश से ${result.deletedCount || 0} पुरानी खबरें स्थायी रूप से हटाई गईं।`
      });
    }

    if (action === 'purge_old_articles') {
      const safeDays = Math.max(30, Math.min(365, Number(daysOld) || 90));
      const cutoff = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);

      let skipInternalSnapshot = false;
      try {
        const dbStats = await mongoose.connection.db?.stats();
        if (dbStats) {
          const used = Number(dbStats.storageSize || 0) + Number(dbStats.indexSize || 0);
          skipInternalSnapshot = used / (512 * 1024 * 1024) >= 0.85;
        }
      } catch {}

      if (!skipInternalSnapshot) {
        await createInternalSnapshot('AUTO', 'MANUAL_ON_DEMAND');
      }

      const oldFilter = {
        deletedAt: null,
        isFeatured: { $ne: true },
        isBreaking: { $ne: true },
        publishedAt: { $lt: cutoff }
      };
      const toDelete = await Article.find(oldFilter).select('coverImage').lean();
      const result = await Article.deleteMany(oldFilter);
      cleanupOrphanCloudinaryImages(toDelete.map((a: any) => a.coverImage)).catch(() => {});

      recordSecurityIncident({
        eventType: 'SUPER_ADMIN_STORAGE_CLEANUP',
        severity: 'MEDIUM',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/super-admin/cleanup-old',
        statusCode: 200,
        message: `सुपर एडमिन द्वारा ${safeDays}+ दिन पुरानी ${result.deletedCount || 0} खबरें हटाई गईं (internalSnapshot=${!skipInternalSnapshot})`
      });

      return res.json({
        success: true,
        deletedCount: result.deletedCount || 0,
        message: `🧹 ${safeDays}+ दिन पुरानी ${result.deletedCount || 0} खबरें हटाई गईं।`
      });
    }

    if (action === 'purge_old_logs') {
      const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      const result = await SecurityLog.deleteMany({ timestamp: { $lt: cutoff } });

      recordSecurityIncident({
        eventType: 'SUPER_ADMIN_STORAGE_CLEANUP',
        severity: 'LOW',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/super-admin/cleanup-old',
        statusCode: 200,
        message: `सुपर एडमिन द्वारा 30+ दिन पुराने ${result.deletedCount || 0} सुरक्षा लॉग साफ़ किए गए`
      });

      return res.json({
        success: true,
        deletedCount: result.deletedCount || 0,
        message: `🛡️ 30+ दिन पुराने ${result.deletedCount || 0} सुरक्षा लॉग साफ़ किए गए।`
      });
    }

    return res.status(400).json({ success: false, message: 'अमान्य क्लीनअप विकल्प' });
  } catch (err: any) {
    res.status(500).json({ success: false, message: 'क्लीनअप विफल रहा', error: err.message });
  }
});

export default router;
