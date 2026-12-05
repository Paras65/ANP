import api from '../api/client';

interface CloudinarySignatureResponse {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  folder: string;
  signature: string;
  uploadPreset?: string;
}

/**
 * Uploads an image file directly from Admin browser to Cloudinary using a short-lived
 * server-generated HMAC-SHA1 signature (API Secret never leaves the backend).
 */
export async function uploadImageToCloudinary(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('कृपया केवल मान्य इमेज फ़ाइल (JPG, PNG, WEBP) चुनें।');
  }

  if (file.size > 10 * 1024 * 1024) {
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
  formData.append('file', file);
  formData.append('api_key', apiKey);
  formData.append('timestamp', String(timestamp));
  formData.append('folder', folder);
  formData.append('signature', signature);
  if (uploadPreset) {
    formData.append('upload_preset', uploadPreset);
  }

  const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
    method: 'POST',
    body: formData
  });

  const uploadData = await uploadRes.json();
  if (!uploadRes.ok || !uploadData?.secure_url) {
    throw new Error(uploadData?.error?.message || 'Cloudinary पर फ़ोटो अपलोड करने में विफल।');
  }

  return String(uploadData.secure_url);
}
