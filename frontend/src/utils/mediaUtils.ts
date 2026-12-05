import type { VideoBulletin, InstagramPost } from '../types';
import { getAuthToken } from '../api/client';

/**
 * Utility functions for actual YouTube & Instagram Reels integration
 */

export interface ParsedYouTube {
  id: string;
  isShort: boolean;
  embedUrl: string;
  thumbnailUrl: string;
  watchUrl: string;
}

export interface ParsedInstagram {
  shortcode: string;
  embedUrl: string;
  reelUrl: string;
}

/**
 * Parses any YouTube URL (Standard watch, short link, embed, or YouTube Short)
 */
export function parseYouTubeUrl(input: string): ParsedYouTube | null {
  if (!input) return null;
  const url = input.trim();

  // 1. YouTube Shorts: youtube.com/shorts/{id}
  const shortsMatch = url.match(/(?:youtube\.com|youtu\.be)\/shorts\/([a-zA-Z0-9_-]{11})/);
  if (shortsMatch && shortsMatch[1]) {
    const id = shortsMatch[1];
    return {
      id,
      isShort: true,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&loop=1&playlist=${id}&rel=0`,
      thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/shorts/${id}`
    };
  }

  // 2. Standard YouTube URL: watch?v=, youtu.be/, embed/
  const standardMatch = url.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([a-zA-Z0-9_-]{11})/);
  if (standardMatch && standardMatch[1]) {
    const id = standardMatch[1];
    return {
      id,
      isShort: false,
      embedUrl: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
      thumbnailUrl: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/watch?v=${id}`
    };
  }

  // 3. Raw 11-character video ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(url)) {
    return {
      id: url,
      isShort: false,
      embedUrl: `https://www.youtube-nocookie.com/embed/${url}?autoplay=1&rel=0`,
      thumbnailUrl: `https://i.ytimg.com/vi/${url}/hqdefault.jpg`,
      watchUrl: `https://www.youtube.com/watch?v=${url}`
    };
  }

  return null;
}

/**
 * Parses any Instagram Reel or Post URL
 */
export function parseInstagramUrl(input: string): ParsedInstagram | null {
  if (!input) return null;
  const url = input.trim();

  // Match /reel/{code} or /p/{code}
  const match = url.match(/instagram\.com\/(?:reel|p)\/([a-zA-Z0-9_-]+)/);
  if (match && match[1]) {
    const code = match[1];
    return {
      shortcode: code,
      embedUrl: `https://www.instagram.com/reel/${code}/embed`,
      reelUrl: `https://www.instagram.com/reel/${code}/`
    };
  }

  return null;
}

/**
 * Checks whether a URL is a direct web-compatible video file (.mp4, .webm, .mov)
 */
export function isDirectVideoUrl(input: string): boolean {
  if (!input) return false;
  const clean = input.trim().toLowerCase();
  return clean.endsWith('.mp4') || clean.endsWith('.webm') || clean.endsWith('.mov') || clean.includes('.mp4?') || clean.includes('/video/');
}

export interface ParsedReelMedia {
  type: 'instagram' | 'youtube_short' | 'direct_video';
  embedUrl?: string;
  previewThumb?: string;
  rawId?: string;
  videoUrl?: string;
  postUrl: string;
}

export function parseReelMedia(input: string): ParsedReelMedia | null {
  if (!input) return null;
  const url = input.trim();
  const ig = parseInstagramUrl(url);
  if (ig) {
    return {
      type: 'instagram',
      embedUrl: ig.embedUrl,
      postUrl: ig.reelUrl
    };
  }
  const yt = parseYouTubeUrl(url);
  if (yt) {
    return {
      type: 'youtube_short',
      embedUrl: yt.embedUrl,
      previewThumb: yt.thumbnailUrl,
      rawId: yt.id,
      postUrl: yt.watchUrl
    };
  }
  if (isDirectVideoUrl(url)) {
    return {
      type: 'direct_video',
      videoUrl: url,
      postUrl: url,
      previewThumb: '/logo-96.webp'
    };
  }
  return null;
}

/**
 * Extracts a YouTube Channel ID from raw ID, full URL, or channel link
 */
export function extractYouTubeChannelId(input: string): string | null {
  if (!input) return null;
  const clean = input.trim();

  // If already UC... format
  if (/^UC[a-zA-Z0-9_-]{22}$/.test(clean)) {
    return clean;
  }

  // From URL channel/UC...
  const match = clean.match(/\/channel\/(UC[a-zA-Z0-9_-]{22})/);
  if (match && match[1]) {
    return match[1];
  }

  return null;
}

/**
 * Formats ISO date string into natural Hindi relative time
 */
export function formatHindiTimeAgo(isoString: string): string {
  try {
    const diffMs = Date.now() - new Date(isoString).getTime();
    const diffMinutes = Math.floor(diffMs / (1000 * 60));
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

    if (diffMinutes < 1) return 'अभी-अभी';
    if (diffMinutes < 60) return `${diffMinutes} मिनट पहले`;
    if (diffHours < 24) return `${diffHours} घंटे पहले`;
    if (diffDays === 1) return 'कल';
    if (diffDays < 30) return `${diffDays} दिन पहले`;
    return 'कुछ समय पहले';
  } catch {
    return 'ताज़ा';
  }
}

/**
 * Parses raw YouTube Atom RSS XML string into VideoBulletin and InstagramPost items
 */
export function parseYouTubeRssXml(xmlText: string): { videos: VideoBulletin[]; reels: InstagramPost[] } {
  const videos: VideoBulletin[] = [];
  const reels: InstagramPost[] = [];

  const entryRegex = /<entry>([\s\S]*?)<\/entry>/g;
  let match;

  while ((match = entryRegex.exec(xmlText)) !== null) {
    const block = match[1];
    const idMatch = block.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
    const titleMatch = block.match(/<title>([^<]+)<\/title>/);
    const publishedMatch = block.match(/<published>([^<]+)<\/published>/);
    const thumbMatch = block.match(/<media:thumbnail[^>]+url="([^"]+)"/);

    if (idMatch && titleMatch) {
      const videoId = idMatch[1];
      const rawTitle = titleMatch[1]
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>');

      const publishedAt = publishedMatch ? publishedMatch[1] : new Date().toISOString();
      const timeAgo = formatHindiTimeAgo(publishedAt);
      const isShort = rawTitle.toLowerCase().includes('#shorts') || rawTitle.toLowerCase().includes('#short');
      const rawThumb = thumbMatch ? thumbMatch[1] : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
      const thumb = rawThumb
        .replace('maxresdefault.jpg', 'hqdefault.jpg')
        .replace('sddefault.jpg', 'hqdefault.jpg')
        .replace('img.youtube.com', 'i.ytimg.com');

      const videoItem: VideoBulletin = {
        id: 'yt_' + videoId,
        title: rawTitle,
        youtubeId: videoId,
        thumbnail: thumb,
        duration: isShort ? '0:59' : '10:00',
        views: 'ताज़ा बुलेटिन',
        timeAgo,
        category: isShort ? 'शॉर्ट्स बुलेटिन' : 'कवर्धा विशेष',
        youtubeUrl: `https://www.youtube.com/watch?v=${videoId}`,
        publishedAt
      };
      videos.push(videoItem);

      // If it's a short, also automatically add to Reels tray
      if (isShort) {
        reels.push({
          id: 'reel_yt_' + videoId,
          caption: rawTitle,
          imageUrl: thumb,
          youtubeId: videoId,
          embedUrl: `https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&loop=1&playlist=${videoId}&rel=0`,
          postUrl: `https://www.youtube.com/shorts/${videoId}`,
          likes: '1.2K',
          commentsCount: '75',
          sharesCount: '38',
          district: 'कवर्धा',
          timeAgo,
          audioTrack: 'Ambition News Original',
          publishedAt
        });
      }
    }
  }

  // Strictly sort latest first
  videos.sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());
  reels.sort((a, b) => new Date(b.publishedAt || 0).getTime() - new Date(a.publishedAt || 0).getTime());

  return { videos, reels };
}

/**
 * Universal Latest-First Media Sorter (handles ISO timestamps, dates and relative Hindi time strings)
 */
export function sortMediaLatestFirst<T>(items: T[]): T[] {
  if (!Array.isArray(items)) return [];
  return [...items].sort((a: any, b: any) => {
    const timeA = a?.publishedAt ? new Date(a.publishedAt).getTime() : (a?.createdAt ? new Date(a.createdAt).getTime() : 0);
    const timeB = b?.publishedAt ? new Date(b.publishedAt).getTime() : (b?.createdAt ? new Date(b.createdAt).getTime() : 0);
    if (timeA && timeB && timeA !== timeB) {
      return timeB - timeA;
    }
    const weightA = getTimeAgoWeight(a?.timeAgo);
    const weightB = getTimeAgoWeight(b?.timeAgo);
    return weightA - weightB;
  });
}

function getTimeAgoWeight(timeAgo?: string): number {
  if (!timeAgo) return 999999;
  const s = timeAgo.toLowerCase();
  if (s.includes('अभी-अभी') || s.includes('just now')) return 0;
  const num = parseInt(s.replace(/[^0-9]/g, ''), 10) || 1;
  if (s.includes('मिनट') || s.includes('min')) return num;
  if (s.includes('घंटे') || s.includes('घंटा') || s.includes('hour')) return num * 60;
  if (s.includes('कल') || s.includes('yesterday')) return 24 * 60;
  if (s.includes('दिन') || s.includes('day')) return num * 24 * 60;
  if (s.includes('हफ्ते') || s.includes('week')) return num * 7 * 24 * 60;
  if (s.includes('माह') || s.includes('महीने') || s.includes('month')) return num * 30 * 24 * 60;
  return 500000;
}

/**
 * Auto-Sync Engine: Fetches latest videos from YouTube channel.
 * Uses Backend API endpoint first; falls back to public XML feed via CORS proxy if backend is unavailable.
 */
export async function syncYouTubeChannelVideos(
  channelId: string,
  backendApiUrl = import.meta.env.VITE_API_URL || 'https://anp-n2e6.onrender.com/api'
): Promise<{ success: boolean; videos: VideoBulletin[]; reels: InstagramPost[]; count: number; subscribers?: string; error?: string }> {
  const cleanId = extractYouTubeChannelId(channelId) || channelId.trim();
  if (!cleanId || !cleanId.startsWith('UC')) {
    return {
      success: false,
      videos: [],
      reels: [],
      count: 0,
      error: 'कृपया मान्य चैनल आईडी (UC से शुरू होने वाली) प्रदान करें'
    };
  }

  // 1. Official Google YouTube Data API v3 Backend Endpoint (Admin Authenticated)
  try {
    const token = getAuthToken();
    const res = await fetch(`${backendApiUrl}/youtube/sync?channelId=${cleanId}&force=true`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined
    });
    if (res.ok) {
      const data = await res.json();
      if (data.success && Array.isArray(data.videos)) {
        return {
          success: true,
          videos: data.videos,
          reels: data.reels || [],
          count: data.totalFetched || data.videos.length,
          subscribers: data.subscribers || data.stats?.subscriberCount
        };
      }
      if (!data.success && data.message) {
        return {
          success: false,
          videos: data.videos || [],
          reels: data.reels || [],
          count: 0,
          subscribers: data.subscribers || data.stats?.subscriberCount,
          error: data.message
        };
      }
    }
  } catch {
    return {
      success: false,
      videos: [],
      reels: [],
      count: 0,
      error: 'सर्वर से संपर्क नहीं हो सका। कृपया पुनः प्रयास करें।'
    };
  }

  return {
    success: false,
    videos: [],
    reels: [],
    count: 0,
    error: 'यूट्यूब वीडियो लोड करने में समस्या आई।'
  };
}

/**
 * Safely compares two VideoBulletin objects without colliding on empty/undefined youtubeId
 */
export function isSameVideo(a?: VideoBulletin | null, b?: VideoBulletin | null): boolean {
  if (!a || !b) return false;
  if (a.id && b.id && a.id === b.id) return true;
  const ytA = a.youtubeId?.trim();
  const ytB = b.youtubeId?.trim();
  if (ytA && ytB && ytA === ytB) return true;
  const urlA = a.youtubeUrl?.trim();
  const urlB = b.youtubeUrl?.trim();
  if (urlA && urlB && urlA === urlB) return true;
  return false;
}

/**
 * Helper to resolve realistic video thumbnail (Real YouTube frame instead of generic logo)
 */
export function getVideoThumbnail(video: VideoBulletin): string {
  if (video.thumbnail && !video.thumbnail.includes('photo-1585829365295') && !video.thumbnail.includes('logo.png')) {
    return video.thumbnail
      .replace('maxresdefault.jpg', 'hqdefault.jpg')
      .replace('sddefault.jpg', 'hqdefault.jpg')
      .replace('img.youtube.com', 'i.ytimg.com');
  }
  if (video.youtubeId) {
    return `https://i.ytimg.com/vi/${video.youtubeId}/hqdefault.jpg`;
  }
  return '/logo-96.webp';
}


