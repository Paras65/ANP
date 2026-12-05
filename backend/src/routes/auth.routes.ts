import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { requireAdminAuth, type AdminAuthRequest } from '../middleware/auth.middleware.js';
import { authLimiter, contentCreationLimiter } from '../middleware/rateLimiter.middleware.js';
import { TwoFactorService } from '../services/twoFactor.service.js';
import { getJwtSecret, getPinDigest, getClientIp } from '../utils/jwtSecret.js';
import { Article } from '../models/Article.model.js';
import { SecurityLog } from '../models/SecurityLog.model.js';
import { generateFullDatabaseSnapshot, createInternalSnapshot } from '../services/backup.service.js';
import { 
  recordSecurityIncident, 
  getSecurityDashboardStats, 
  clearSecurityLogs 
} from '../services/securityAudit.service.js';

const router = Router();

function generateAdminJwt(): string {
  const activePin = process.env.ADMIN_PIN?.trim() || '';
  return jwt.sign(
    { role: 'admin', desk: 'editorial', ...(activePin ? { pinDigest: getPinDigest(activePin) } : {}) },
    getJwtSecret(),
    { expiresIn: '24h' }
  );
}

// 1. GET /api/auth/pin-status - Check if ADMIN_PIN is present in server environment
router.get('/auth/pin-status', async (_req: Request, res: Response) => {
  const isConfigured = Boolean(process.env.ADMIN_PIN && process.env.ADMIN_PIN.trim());
  res.json({ success: true, isConfigured });
});

// 2. POST /api/auth/verify-admin - Cryptographic Verification STRICTLY against process.env.ADMIN_PIN
router.post('/auth/verify-admin', authLimiter, async (req: Request, res: Response) => {
  try {
    const { pin } = req.body;
    if (!pin) {
      return res.status(400).json({ success: false, message: 'पिन आवश्यक है' });
    }

    const expectedPin = process.env.ADMIN_PIN?.trim();

    if (!expectedPin) {
      return res.status(503).json({ 
        success: false, 
        message: 'सर्वर सुरक्षा अलर्ट: एडमिन पिन सर्वर एनवायरनमेंट (ADMIN_PIN) में सेट नहीं है।' 
      });
    }

    // Constant-time cryptographic comparison (Defeats timing attacks, validates ONLY from ENV)
    const jwtSecret = getJwtSecret();
    const bufInput = Buffer.from(crypto.createHmac('sha256', jwtSecret).update(String(pin).trim()).digest('hex'));
    const bufExpected = Buffer.from(crypto.createHmac('sha256', jwtSecret).update(expectedPin).digest('hex'));
    const isMatch = bufInput.length === bufExpected.length && crypto.timingSafeEqual(bufInput, bufExpected);

    if (isMatch) {
      // Check if 2FA is active on Editorial Admin (DRY TwoFactorService)
      const twoFactorStatus = await TwoFactorService.getStatus('admin_2fa');
      if (twoFactorStatus.enabled) {
        const tempToken = jwt.sign(
          { role: 'admin_temp_2fa', desk: 'editorial' },
          jwtSecret,
          { expiresIn: '5m' }
        );
        return res.json({
          success: true,
          require2FA: true,
          tempToken,
          message: 'पिन सत्यापित। कृपया 6-अंकों का 2FA या बैकअप कोड दर्ज करें।'
        });
      }

      return res.json({ 
        success: true, 
        message: 'प्रमाणीकरण सफल (ENV Validated)',
        token: generateAdminJwt()
      });
    } else {
      const clientIp = getClientIp(req);
      const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

      recordSecurityIncident({
        eventType: 'AUTH_PIN_FAILED',
        severity: 'HIGH',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/auth/verify-admin',
        statusCode: 401,
        message: 'गलत एडमिन पिन दर्ज किया गया (Invalid PIN attempt)'
      });

      return res.status(401).json({ success: false, message: 'गलत एडमिन पिन दर्ज किया गया' });
    }
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 3. POST /api/auth/verify-2fa - Admin Desk 2FA Verification (TOTP or Single-Use Emergency Code)
router.post('/auth/verify-2fa', authLimiter, async (req: Request, res: Response) => {
  try {
    const { tempToken, code } = req.body;
    if (!tempToken || !code) {
      return res.status(400).json({ success: false, message: 'टोकन और 2FA कोड आवश्यक हैं' });
    }

    let decoded: any;
    try {
      decoded = jwt.verify(tempToken, getJwtSecret(), { algorithms: ['HS256'] });
      if (decoded.role !== 'admin_temp_2fa') throw new Error('Invalid token');
    } catch {
      return res.status(401).json({ success: false, message: '2FA सत्र समाप्त या अमान्य है। कृपया पुनः पिन दर्ज करें।' });
    }

    const verifyResult = await TwoFactorService.verifyCodeOrBackup('admin_2fa', code);
    if (!verifyResult.valid) {
      return res.status(401).json({ success: false, message: verifyResult.message || 'अमान्य 2FA कोड या समाप्त बैकअप कोड' });
    }

    if (verifyResult.isBackupCode) {
      recordSecurityIncident({
        eventType: 'EMERGENCY_BACKUP_CODE_USED',
        severity: 'MEDIUM',
        ip: getClientIp(req),
        message: `एडमिन द्वारा आपातकालीन बैकअप कोड का उपयोग किया गया। शेष कोड: ${verifyResult.remainingBackupCodes}`
      });

      return res.json({
        success: true,
        message: `आपातकालीन बैकअप कोड स्वीकृत! शेष बैकअप कोड: ${verifyResult.remainingBackupCodes}`,
        token: generateAdminJwt(),
        backupCodeUsed: true,
        remainingBackupCodes: verifyResult.remainingBackupCodes
      });
    }

    return res.json({
      success: true,
      message: '2FA सत्यापन सफल! स्वागत है।',
      token: generateAdminJwt()
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 4. GET /api/admin/2fa/status - Get current 2FA status for Editorial Admin
router.get('/admin/2fa/status', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const status = await TwoFactorService.getStatus('admin_2fa');
    res.json({
      success: true,
      data: status
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 5. POST /api/admin/2fa/setup - Generate fresh Base32 TOTP secret & 5 Emergency Offline Recovery Codes for Editorial Admin
router.post('/admin/2fa/setup', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const data = await TwoFactorService.startSetup('admin_2fa_pending', 'admin_editorial');
    res.json({
      success: true,
      data
    });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 6. POST /api/admin/2fa/verify-and-enable - Verify test code & enable 2FA for Editorial Admin
router.post('/admin/2fa/verify-and-enable', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, message: 'सत्यापन कोड आवश्यक है' });
    }

    const isValid = await TwoFactorService.verifyAndEnable('admin_2fa', 'admin_2fa_pending', code);
    if (!isValid) {
      return res.status(400).json({ success: false, message: 'अमान्य 6-अंकों का कोड। कृपया Authenticator ऐप का ताज़ा कोड दर्ज करें।' });
    }

    recordSecurityIncident({
      eventType: 'TWO_FACTOR_ENABLED',
      severity: 'HIGH',
      ip: getClientIp(req),
      message: 'एडमिन द्वारा न्यूज़ पोर्टल खाते के लिए 2FA प्रमाणीकरण सक्रिय किया गया (RFC 6238 TOTP)'
    });

    res.json({ success: true, message: '🎉 2-फैक्टर ऑथेंटिकेशन (2FA) एडमिन खाते के लिए सफलतापूर्वक सक्रिय हो गया!' });
  } catch (err: any) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// 7. POST /api/admin/2fa/disable - Disable 2FA for Editorial Admin
router.post('/admin/2fa/disable', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    await TwoFactorService.disable('admin_2fa');

    recordSecurityIncident({
      eventType: 'TWO_FACTOR_DISABLED',
      severity: 'HIGH',
      ip: getClientIp(req),
      message: 'एडमिन द्वारा 2FA प्रमाणीकरण निष्क्रिय किया गया'
    });

    res.json({ success: true, message: 'एडमिन 2FA सुरक्षा सफलतापूर्वक निष्क्रिय कर दी गई।' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 8. GET /api/admin/security/stats - Super Admin Security Telemetry & Live Incidents
router.get('/admin/security/stats', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const stats = await getSecurityDashboardStats();
    res.json({ success: true, data: stats });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 9. DELETE /api/admin/security/logs - Super Admin Flush Security Incident Logs
router.delete('/admin/security/logs', requireAdminAuth, async (_req: Request, res: Response) => {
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

// 10. POST /api/admin/security/test-probe - Super Admin Security Probe Simulation
router.post('/admin/security/test-probe', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const clientIp = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

    recordSecurityIncident({
      eventType: 'SECURITY_AUDIT_PROBE',
      severity: 'LOW',
      ip: clientIp,
      userAgent,
      method: 'POST',
      path: '/api/admin/security/test-probe',
      statusCode: 200,
      message: 'एडमिन द्वारा सुरक्षा मॉनिटर टेस्ट प्रोब सफलतापूर्वक निष्पादित (Admin Security Test Probe)'
    });

    res.json({ success: true, message: 'सुरक्षा टेस्ट प्रोब रिकॉर्ड हो गया! नीचे सूची रिफ्रेश करें।' });
  } catch (err: any) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// 11. GET /api/admin/storage-status - Live MongoDB (512MB) & Cloudinary storage quota telemetry
router.get('/admin/storage-status', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const db = mongoose.connection.db;
    const mongoLimitBytes = 512 * 1024 * 1024; // 512 MB Atlas M0 Free Tier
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

    // Optional Cloudinary usage check (safe 3s timeout, never fails main endpoint)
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
  ).slice(0, 50); // Cap per-batch external API calls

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
      // Non-fatal: continue cleaning remaining assets
    }
  }
}

// 12. GET /api/admin/backup-export - Download Editorial Content JSON Snapshot before cleanup
router.get('/admin/backup-export', requireAdminAuth, contentCreationLimiter, async (req: Request, res: Response) => {
  try {
    const snapshot = await generateFullDatabaseSnapshot();
    const role = (req as AdminAuthRequest).adminUser?.role;

    // Privilege boundary: strip system settings (2FA) & reporter PII for non-super-admin exports
    const safeSnapshot =
      role === 'super_admin'
        ? snapshot
        : {
            ...snapshot,
            data: {
              articles: snapshot.data.articles,
              mandiRates: snapshot.data.mandiRates,
              videos: snapshot.data.videos,
              reels: snapshot.data.reels,
              advertisements: snapshot.data.advertisements
            }
          };

    recordSecurityIncident({
      eventType: 'ADMIN_BACKUP_EXPORTED',
      severity: 'LOW',
      ip: getClientIp(req),
      userAgent: String(req.headers['user-agent'] || 'unknown').slice(0, 120),
      method: 'GET',
      path: '/api/admin/backup-export',
      statusCode: 200,
      message: `एडमिन (${role || 'admin'}) द्वारा JSON बैकअप एक्सपोर्ट डाउनलोड किया गया`
    });

    const dateStr = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="anp-backup-${dateStr}.json"`);
    res.send(JSON.stringify(safeSnapshot, null, 2));
  } catch (err: any) {
    res.status(500).json({ success: false, message: 'बैकअप डाउनलोड करने में त्रुटि', error: err.message });
  }
});

// 13. POST /api/admin/cleanup-old - Safely purge trash, old articles, or old logs
router.post('/admin/cleanup-old', requireAdminAuth, contentCreationLimiter, async (req: Request, res: Response) => {
  try {
    const { action, daysOld = 90 } = req.body || {};
    const clientIp = getClientIp(req);
    const userAgent = String(req.headers['user-agent'] || 'unknown').slice(0, 120);

    if (action === 'purge_trash') {
      const toDelete = await Article.find({ deletedAt: { $ne: null } }).select('coverImage').lean();
      const result = await Article.deleteMany({ deletedAt: { $ne: null } });
      cleanupOrphanCloudinaryImages(toDelete.map((a: any) => a.coverImage)).catch(() => {});

      recordSecurityIncident({
        eventType: 'ADMIN_STORAGE_CLEANUP',
        severity: 'MEDIUM',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/admin/cleanup-old',
        statusCode: 200,
        message: `ट्रैश से ${result.deletedCount || 0} खबरें स्थायी रूप से हटाई गईं`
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

      // Quota-aware safety: skip internal DB snapshot if MongoDB is already >=85% full to prevent quota failure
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
        eventType: 'ADMIN_STORAGE_CLEANUP',
        severity: 'MEDIUM',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/admin/cleanup-old',
        statusCode: 200,
        message: `${safeDays}+ दिन पुरानी ${result.deletedCount || 0} खबरें हटाई गईं (internalSnapshot=${!skipInternalSnapshot})`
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
        eventType: 'ADMIN_STORAGE_CLEANUP',
        severity: 'LOW',
        ip: clientIp,
        userAgent,
        method: 'POST',
        path: '/api/admin/cleanup-old',
        statusCode: 200,
        message: `30+ दिन पुराने ${result.deletedCount || 0} सुरक्षा लॉग साफ़ किए गए`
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
