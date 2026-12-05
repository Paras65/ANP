import api from '../api/client';

export const SAFE_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif';

interface CloudinarySignatureResponse {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
  uploadPreset?: string;
}

/**
 * Compresses & resizes large mobile camera photos (>1.2MB or >1600px) in-browser
 * so 12-20MB phone photos upload in ~1s without hitting size limits.
 */
async function compressImageIfNeeded(file: File): Promise<File> {
  if (file.size <= 1.2 * 1024 * 1024) return file;

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 1600;
      let { width, height } = img;

      if (width <= maxDim && height <= maxDim && file.size <= 2.5 * 1024 * 1024) {
        resolve(file);
        return;
      }

      if (width > maxDim || height > maxDim) {
        if (width >= height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve(file);
        return;
      }

      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size >= file.size) {
            resolve(file);
            return;
          }
          const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
          const compressed = new File([blob], file.name.replace(/\.[^.]+$/, `.${ext}`), {
            type: blob.type,
            lastModified: Date.now()
          });
          resolve(compressed);
        },
        'image/webp',
        0.85
      );
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
}

/**
 * Uploads an image file directly from Admin browser to Cloudinary using a short-lived
 * server-generated HMAC-SHA1 signature (API Secret never leaves the backend).
 */
export async function uploadImageToCloudinary(file: File): Promise<string> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('कृपया केवल मान्य इमेज फ़ाइल (JPG, PNG, WEBP, HEIC) चुनें।');
  }

  const preparedFile = await compressImageIfNeeded(file);

  if (preparedFile.size > 10 * 1024 * 1024) {
    throw new Error('कृपया 10 MB से छोटी इमेज फ़ाइल चुनें।');
  }

  const sigRes = await api.post<{ success: boolean; data?: CloudinarySignatureResponse; message?: string }>(
    '/media/cloudinary-signature'
  );

  if (!sigRes.data?.success || !sigRes.data?.data) {
    throw new Error(sigRes.data?.message || 'Cloudinary अपलोड अनुमति प्राप्त नहीं हो सकी।');
  }

  const { cloudName, apiKey, timestamp, folder, signature, uploadPreset } = sigRes.data.data;

  const formData = new FormData();
  formData.append('file', preparedFile);
  formData.append('api_key', apiKey);
  formData.append('timestamp', String(timestamp));
  formData.append('folder', folder);
  formData.append('signature', signature);
  if (uploadPreset) {
    formData.append('upload_preset', uploadPreset);
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 45000);

  try {
    const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: 'POST',
      body: formData,
      signal: controller.signal
    });

    const uploadData = await uploadRes.json();
    if (!uploadRes.ok || !uploadData?.secure_url) {
      throw new Error(uploadData?.error?.message || 'Cloudinary पर फ़ोटो अपलोड करने में विफल।');
    }

    return String(uploadData.secure_url);
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new Error('धीमे नेटवर्क के कारण अपलोड टाइमआउट हो गया। कृपया पुनः प्रयास करें।');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
}
