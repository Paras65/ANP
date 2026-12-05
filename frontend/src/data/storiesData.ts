import type { Article, VideoBulletin, MandiRate } from '../types';
import { getCategoryTheme, getSmartCoverImage } from '../utils/categoryTheme';
import { getOptimizedImageUrl } from '../utils/imageUtils';

export interface StoryItem {
  id: string;
  label: string;
  title: string;
  image: string;
  category: string;
  district: string;
  excerpt: string;
  badge?: string;
  ringGradient: string;
  seen?: boolean;
  articleId?: string;
}

export const EDITORIAL_STORIES: StoryItem[] = [];

export const DEMO_STORIES = EDITORIAL_STORIES;

// Helper to synthesize fresh, rich stories from live portal content
export function generateStoriesList(
  articles: Article[] = [],
  latestVideo?: VideoBulletin,
  topMandiRate?: MandiRate,
  targetDistrict?: string
): StoryItem[] {
  const dynamicList: StoryItem[] = [];

  // 1. Live TV Story (Live YouTube video or channel anchor)
  dynamicList.push({
    id: 's-live',
    label: 'लाइव टीवी',
    title: latestVideo?.title || 'Ambition News लाइव बुलेटिन: कवर्धा व प्रदेश की आज की बड़ी खबरें',
    image: latestVideo?.thumbnail && !latestVideo.thumbnail.includes('photo-1585829365295') 
      ? getOptimizedImageUrl(latestVideo.thumbnail, 'thumbnail') 
      : '/logo-96.webp',
    category: '🔴 LIVE',
    district: 'कवर्धा HQ',
    excerpt: 'कवर्धा स्टूडियो से सीधा प्रसारण: भोरमदेव, किसान अंतर राशि व मौसम का ताजा हाल।',
    badge: 'LIVE',
    ringGradient: 'from-red-500 via-rose-600 to-amber-500'
  });

  // 2. Target District Story (If user selected a specific district other than 'सभी')
  const isSpecificDistrict = targetDistrict && targetDistrict !== 'सभी';
  let districtArticle: Article | undefined;
  
  if (isSpecificDistrict) {
    const cleanTokens = targetDistrict.replace(/[()]/g, ' ').split(/\s+/).filter(Boolean);
    districtArticle = articles.find(a => 
      cleanTokens.some(token => a.district.toLowerCase().includes(token.toLowerCase()))
    );
  }

  if (districtArticle) {
    const theme = getCategoryTheme(districtArticle.category, districtArticle.title, districtArticle.district);
    const districtLabel = (targetDistrict || districtArticle.district).replace(/ \(.*\)/, '').slice(0, 8);
    dynamicList.push({
      id: `s-district-${districtArticle._id}`,
      label: districtLabel,
      title: districtArticle.title,
      image: getSmartCoverImage(districtArticle.coverImage, districtArticle.category, districtArticle.title, districtArticle.district),
      category: districtArticle.category,
      district: districtArticle.district,
      excerpt: districtArticle.excerpt,
      badge: '📍 ज़िला',
      ringGradient: theme.ringGradient || 'from-red-500 via-amber-500 to-orange-500',
      articleId: districtArticle._id
    });
  }

  // 3. Kawardha HQ Story (Anchor hub for the portal - if not already added as districtArticle)
  const kwdArticle = articles.find(a => 
    (!districtArticle || a._id !== districtArticle._id) && 
    (a.district.includes('कवर्धा') || a.district.includes('कबीरधाम'))
  );
  if (kwdArticle) {
    dynamicList.push({
      id: `s-${kwdArticle._id}`,
      label: 'कवर्धा HQ',
      title: kwdArticle.title,
      image: kwdArticle.coverImage || 'https://images.unsplash.com/photo-1544735716-392fe2489ffa?w=140&auto=format&fit=crop&q=60',
      category: kwdArticle.category,
      district: kwdArticle.district,
      excerpt: kwdArticle.excerpt,
      badge: 'HQ',
      ringGradient: 'from-amber-400 via-orange-500 to-red-500',
      articleId: kwdArticle._id
    });
  }

  // 4. Live Mandi Story (from top live crop rate, localized if matched)
  if (topMandiRate) {
    dynamicList.push({
      id: 's-mandi',
      label: 'मंडी भाव',
      title: `आज के मंडी भाव: ${topMandiRate.crop} (${topMandiRate.mandi}) में ₹${topMandiRate.rate.toLocaleString('en-IN')}`,
      image: 'https://images.unsplash.com/photo-1589923188900-85dae523342b?w=140&auto=format&fit=crop&q=60',
      category: 'कृषि',
      district: `${topMandiRate.mandi} मंडी`,
      excerpt: `${topMandiRate.mandi} कृषि उपज मंडी में आज का भाव दर्ज। किसानों को मिला तुरंत नकद भुगतान।`,
      badge: 'भाव',
      ringGradient: 'from-emerald-400 via-teal-500 to-green-600'
    });
  }

  // 5. Remaining top articles dynamically converted into web story circles
  const excludedIds = new Set([districtArticle?._id, kwdArticle?._id].filter(Boolean));
  const remaining = articles.filter(a => !excludedIds.has(a._id)).slice(0, 5);

  remaining.forEach((art) => {
    const theme = getCategoryTheme(art.category, art.title, art.district);
    dynamicList.push({
      id: `s-${art._id}`,
      label: art.district.replace(/ \(.*\)/, '').slice(0, 8) || theme.badgeText,
      title: art.title,
      image: getSmartCoverImage(art.coverImage, art.category, art.title, art.district),
      category: art.category,
      district: art.district,
      excerpt: art.excerpt,
      badge: art.isBreaking ? 'ब्रेकिंग' : theme.icon,
      ringGradient: theme.ringGradient,
      articleId: art._id
    });
  });

  return dynamicList;
}
