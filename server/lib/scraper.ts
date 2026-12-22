import * as cheerio from 'cheerio';
import type { ArticleBlock } from '../types.ts';
import {
  PAGINATION_CONTAINER_SELECTOR,
  isPaginationText,
  isSameWebsiteDomain,
  isSourceAttributionText,
  stripSourceLinksInCheerio,
  stripSourceUrlsFromText,
} from './sanitize.ts';
import { safeFetch } from './ssrf.ts';

export interface DecodedUrlResult {
  originalUrl: string;
  resolvedUrl: string;
  wasFacebookRedirect: boolean;
}

export interface ScrapedImage {
  url: string;
  alt: string;
  caption?: string;
  isFeatured?: boolean;
  sourceOrigin: 'og' | 'twitter' | 'featured' | 'content';
  estimatedSize: number;
}

export interface ScrapedArticle {
  originalUrl: string;
  resolvedUrl: string;
  wasFacebookRedirect: boolean;
  title: string;
  description: string;
  textContent: string;
  wordCount: number;
  extractionIncomplete: boolean;
  structuredBlocks: ArticleBlock[];
  hasRecipeData: boolean;
  pagesFetched: number;
  images: ScrapedImage[];
}

export function decodeSourceUrl(input: string): DecodedUrlResult {
  const trimmed = input.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Please enter a valid article URL starting with https:// or http://.');
  }

  const host = parsed.hostname.toLowerCase();
  const isFacebookRedirectHost =
    host === 'l.facebook.com' ||
    host === 'lm.facebook.com' ||
    host === 'm.facebook.com' ||
    host === 'www.facebook.com';

  if (isFacebookRedirectHost && (parsed.pathname === '/l.php' || parsed.pathname === '/flx/warn/')) {
    const uParam = parsed.searchParams.get('u');
    if (uParam) {
      let decoded = uParam;
      try {
        if (decoded.includes('%3A%2F%2F') || decoded.includes('%25')) {
          decoded = decodeURIComponent(decoded);
        }
      } catch {
        // keep first decode from searchParams
      }
      try {
        const target = new URL(decoded);
        if (target.protocol === 'http:' || target.protocol === 'https:') {
          return {
            originalUrl: trimmed,
            resolvedUrl: target.toString(),
            wasFacebookRedirect: true,
          };
        }
      } catch {
        throw new Error('The Facebook redirect link did not contain a valid destination URL.');
      }
    }
  }

  return {
    originalUrl: trimmed,
    resolvedUrl: parsed.toString(),
    wasFacebookRedirect: false,
  };
}

/**
 * Non-article blocks that must ALWAYS be stripped — even when they sit inside
 * the article container and even when they wrap child <article> cards.
 */
const HARD_NOISE_SELECTORS = [
  'script',
  'style',
  'noscript',
  'iframe',
  'svg',
  'canvas',
  'template',
  'button',
  'form',
  '[role="navigation"]',
  '[role="complementary"]',
  '[role="menu"]',
  '[aria-hidden="true"]',
  '.menu',
  '.nav-menu',
  '.breadcrumb',
  '.breadcrumbs',
  '[class*="breadcrumb"]',
  // Sidebars & widgets
  '.sidebar',
  '#sidebar',
  '[id*="sidebar"]',
  '[class*="sidebar"]',
  '.widget',
  '.widgets',
  '.widget-area',
  '[class*="widget-area"]',
  '[class*="wp-block-widget"]',
  // Related posts / recommendations / "you may also like"
  '.related',
  '#related',
  '.related-posts',
  '.related-articles',
  '.related-content',
  '.related-wrap',
  '.related-wrapper',
  '.related-box',
  '.related-section',
  '.related-items',
  '.related-links',
  '.related_posts',
  '.related_articles',
  '.yarpp-related',
  '.yarpp-related-widget',
  '.jp-relatedposts',
  '.jp-relatedposts-items',
  '.crp_related',
  '.contextual-related-posts',
  '.relpost-thumb-wrapper',
  '.relpost-block-container',
  '.rp4wp-related-posts',
  '.pp-related-posts',
  '.wpp-list',
  '.tptn_posts',
  '.td_block_related_posts',
  '.mvp-related-posts',
  '.jnews_related_post_container',
  '.wp-block-jetpack-related-posts',
  '.wp-block-latest-posts',
  '.wp-block-query',
  '.wp-block-post-template',
  '[class*="related-post"]',
  '[class*="related_post"]',
  '[class*="related-article"]',
  '[class*="related_article"]',
  '[class*="related-item"]',
  '[class*="related-content"]',
  '[class*="related-box"]',
  '[class*="related-wrap"]',
  '[class*="related-list"]',
  '[class*="related-grid"]',
  '[class*="yarpp"]',
  '[class*="jp-related"]',
  '[id*="related-post"]',
  '[id*="related_post"]',
  '[id*="related-article"]',
  '[id*="yarpp"]',
  '.you-may-also-like',
  '.may-also-like',
  '.also-like',
  '.read-also',
  '.read-more-posts',
  '.more-stories',
  '.more-posts',
  '.recommended',
  '.recommended-posts',
  '.recommended-articles',
  '.popular-posts',
  '.trending-posts',
  '.latest-posts',
  '.recent-posts',
  '.most-read',
  '.top-posts',
  '.also-read',
  '.next-post',
  '.prev-post',
  '.previous-post',
  '.next-article',
  '.prev-article',
  '.post-navigation',
  '.posts-navigation',
  '.single-post-nav',
  '.prev-next',
  '.prev-next-post',
  '.nav-previous',
  '.nav-next',
  '[class*="also-like"]',
  '[class*="you-may"]',
  '[class*="read-also"]',
  '[class*="more-stories"]',
  '[class*="more-posts"]',
  '[class*="recommended-post"]',
  '[class*="popular-post"]',
  '[class*="trending-post"]',
  '[class*="latest-post"]',
  '[class*="recent-post"]',
  '[class*="most-read"]',
  '[class*="next-post"]',
  '[class*="prev-post"]',
  '[class*="post-navigation"]',
  '[class*="article-nav"]',
  // Ads & native recommendation networks
  '.ads',
  '.ad',
  '.advert',
  '.advertisement',
  '.ad-unit',
  '.ad-box',
  '.ad-container',
  '.ad-wrapper',
  '.ad-slot',
  '.ad-banner',
  '.ad-space',
  '.ad-label',
  '.adsbygoogle',
  '.sponsored',
  '.sponsored-content',
  '.native-ad',
  '[class*="ad-unit"]',
  '[class*="ad-slot"]',
  '[class*="ad-container"]',
  '[class*="ad-wrapper"]',
  '[class*="ad-banner"]',
  '[class*="ad-box"]',
  '[class*="ad-sense"]',
  '[class*="adsense"]',
  '[class*="adsbygoogle"]',
  '[class*="ad-inserter"]',
  '[id*="ad_inserter"]',
  '[id*="ad-slot"]',
  '[id*="ad-unit"]',
  '[id*="google_ads"]',
  '[data-ad-slot]',
  '[data-ad-client]',
  '.ai-rotate',
  '.ai-insert',
  '.taboola',
  '#taboola',
  '[id*="taboola"]',
  '[class*="taboola"]',
  '.outbrain',
  '[id*="outbrain"]',
  '[class*="outbrain"]',
  '.OB_WIDGET',
  '[class*="mgid"]',
  '[id*="mgid"]',
  '[id*="MarketGid"]',
  '[class*="revcontent"]',
  '[id*="revcontent"]',
  '[class*="mediavine"]',
  '[class*="adthrive"]',
  '[class*="ezoic"]',
  '[id*="ezoic-pub-ad"]',
  '[class*="pubgalaxy"]',
  '[class*="zergnet"]',
  '[id*="zergnet"]',
  '[class*="teads"]',
  '[class*="dianomi"]',
  // Comments, footers, meta, author boxes
  '.comments',
  '#comments',
  '#respond',
  '.comment-list',
  '.comment-respond',
  '.comments-area',
  '.comment-section',
  '[class*="comment-list"]',
  '[class*="comments-area"]',
  '.entry-footer',
  '.post-footer',
  '.article-footer',
  '.entry-meta',
  '.post-meta',
  '.article-meta',
  '.byline',
  '.author-box',
  '.author-info',
  '.author-bio',
  '.author-card',
  '.author-profile',
  '.about-author',
  '.entry-author',
  '.post-author',
  '[class*="author-box"]',
  '[class*="author-bio"]',
  '[class*="author-info"]',
  '[class*="about-author"]',
  '[itemprop="author"]',
  // Share buttons, newsletters, cookies
  '.share',
  '.share-buttons',
  '.share-box',
  '.share-links',
  '.social-share',
  '.social-links',
  '.social-buttons',
  '.sharedaddy',
  '.sd-sharing',
  '.addtoany_share_save_container',
  '.a2a_kit',
  '.heateor_sss_sharing_container',
  '.dpsp-content-wrapper',
  '.mashsb-container',
  '.essb_links',
  '.swp_social_panel',
  '[class*="share-btn"]',
  '[class*="share-button"]',
  '[class*="social-share"]',
  '[class*="sharing-enabled"]',
  '.cookie-banner',
  '.cookie-notice',
  '#cookie-banner',
  '#cookie-notice',
  '.cc-window',
  '.newsletter',
  '.newsletter-signup',
  '.subscribe-box',
  '.optin',
  '.mc4wp-form',
  // Recipe card UI buttons
  '.wprm-recipe-buttons',
  '.wprm-recipe-servings-adjustable-tooltip',
  '.wprm-recipe-jump',
  '.tasty-recipes-buttons',
  '.mv-create-buttons',
  '.mv-create-social',
  '.jump-to-recipe',
  '[class*="jump-to"]',
  '[class*="print-button"]',
  PAGINATION_CONTAINER_SELECTOR,
].join(', ');

/**
 * Structural tags that may wrap the main article container on some themes,
 * so we only remove them when they do NOT contain a primary article container.
 */
const STRUCTURAL_NOISE_SELECTORS = [
  'nav',
  'footer',
  'aside',
  'header',
  '#masthead',
  '#header',
  '.site-header',
  '.entry-header',
  '.post-header',
  '.article-header',
  '[role="banner"]',
].join(', ');

const TIER1_ARTICLE_BODY_SELECTORS = [
  '[itemprop="articleBody"]',
  '.entry-content',
  '.post-content',
  '.article-content',
  '.article-body',
  '.story-body',
  '.single-post-content',
  '.single-content',
  '.td-post-content',
  '.mvp-content-main',
  '.blog-post-content',
  '.post-body',
  '.article__body',
  '.article__content',
  '.content-article',
  '.cms-content',
  '.rich-text',
  '.prose',
];

const TIER2_ARTICLE_SELECTORS = ['article'];
const TIER3_ARTICLE_SELECTORS = ['main', '[role="main"]'];

const ALL_PRIMARY_CONTAINERS_SELECTOR = [
  ...TIER1_ARTICLE_BODY_SELECTORS,
  '.wprm-recipe-container',
  '.wprm-recipe',
  '.tasty-recipes',
  '.tasty-recipe-card',
  '.mv-create-card',
].join(', ');

const RELATED_HEADING_REGEX =
  /^(?:related(?:\s+(?:posts?|articles?|stories|content|recipes?))?|you\s+may\s+(?:also\s+)?like|also\s+like|read\s+(?:also|more|next)|more\s+(?:stories|posts|articles|like\s+this|from\s+us)|recommended(?:\s+for\s+you)?|popular(?:\s+posts?)?|trending(?:\s+now|\s+posts?)?|latest\s+(?:posts?|articles?|stories)|citește\s+și|citeste\s+si|articole\s+(?:similare|recomandate|populare)|s-ar\s+putea\s+să\s+îți\s+placă|te-ar\s+mai\s+putea\s+interesa|alte\s+articole|recomandate|související(?:\s+články)?|podobné\s+články|mohlo\s+by\s+vás\s+zajímat|další\s+články|čtěte\s+také|das\s+könnte\s+dich\s+auch\s+interessieren|ähnliche\s+artikel|mehr\s+dazu|vous\s+aimerez\s+aussi|articles\s+similaires|à\s+lire\s+aussi|también\s+te\s+puede\s+interesar|artículos\s+relacionados|te\s+puede\s+interesar)\s*[:!?]?$/i;

const WP_FEATURED_IMAGE_SELECTORS = [
  '.post-thumbnail img',
  '.featured-image img',
  '.entry-image img',
  '.single-featured-image img',
  '.article-featured-image img',
  '.post-thumb img',
  'img.wp-post-image',
  '[itemprop="image"] img',
];

const NON_ARTICLE_ANCESTOR_FOR_FEATURED = [
  '.related',
  '.related-posts',
  '.related-articles',
  '.yarpp-related',
  '.jp-relatedposts',
  '.crp_related',
  '.sidebar',
  '#sidebar',
  'aside',
  'footer',
  'nav',
  '.comments',
  '#comments',
  '.widget',
  '.widget-area',
  '.author-box',
  '.recommended',
  '.popular-posts',
  '.latest-posts',
  '.trending-posts',
  '.you-may-also-like',
  '.also-like',
  '[class*="related-post"]',
  '[class*="related_post"]',
  '[class*="related-article"]',
  '[class*="also-like"]',
  '[class*="taboola"]',
  '[class*="outbrain"]',
  '[class*="mgid"]',
].join(', ');

const IMAGE_FILE_EXT_REGEX = /\.(?:jpe?g|png|webp|gif|avif|bmp)(?:\?|$)/i;

function isHiddenElement($el: ReturnType<cheerio.CheerioAPI>): boolean {
  if ($el.attr('aria-hidden') === 'true') return true;
  if ($el.attr('hidden') !== undefined) return true;
  const style = ($el.attr('style') ?? '').toLowerCase().replace(/\s+/g, '');
  if (style.includes('display:none') || style.includes('visibility:hidden')) return true;
  return false;
}

function removeNoiseFromScope($: cheerio.CheerioAPI, $root?: ReturnType<cheerio.CheerioAPI>): void {
  const scope = $root ? $root.find(HARD_NOISE_SELECTORS) : $(HARD_NOISE_SELECTORS);
  // Remove hard noise unconditionally — even if it wraps nested <article> cards
  scope.each((_, el) => {
    const $el = $(el);
    if ($el.is('html, body')) return;
    // Never delete the primary article body itself if a site accidentally gave it a fuzzy class like "ad-..."
    if ($el.is(TIER1_ARTICLE_BODY_SELECTORS.join(', '))) return;
    if ($el.closest('html').length === 0) return;
    // Guard against removing a wrapper that literally holds the entire article body
    // UNLESS the element is explicitly a related/comments/sidebar/widget/ad block.
    const isExplicitWidgetOrRelated = $el.is(
      '.related, .related-posts, .related-articles, .yarpp-related, .jp-relatedposts, .crp_related, .comments, #comments, #respond, .sidebar, #sidebar, .widget-area, .author-box, .share-buttons, .sharedaddy, [class*="taboola"], [class*="outbrain"], [class*="mgid"], [class*="revcontent"], .adsbygoogle'
    );
    if (!isExplicitWidgetOrRelated && $el.find(ALL_PRIMARY_CONTAINERS_SELECTOR).length > 0) {
      return;
    }
    $el.remove();
  });

  const structuralScope = $root
    ? $root.find(STRUCTURAL_NOISE_SELECTORS)
    : $(STRUCTURAL_NOISE_SELECTORS);
  structuralScope.each((_, el) => {
    const $el = $(el);
    if ($el.is('html, body')) return;
    if ($el.closest('html').length === 0) return;
    if ($el.find(ALL_PRIMARY_CONTAINERS_SELECTOR).length > 0) return;
    if ($el.is(TIER1_ARTICLE_BODY_SELECTORS.join(', '))) return;
    $el.remove();
  });
}

function removeRelatedHeadingBlocks(
  $: cheerio.CheerioAPI,
  $container: ReturnType<cheerio.CheerioAPI>,
  pageUrl: string
): void {
  // Remove blocks inside the container whose heading is "Related posts" / "You may also like" / etc.
  // and that contain thumbnail links pointing to other articles.
  $container.find('h2, h3, h4, h5, p, strong, span, div').each((_, el) => {
    const $el = $(el);
    if ($el.closest('html').length === 0) return;
    // Avoid matching huge parent containers
    if ($el.children('div, section, article, ul, ol, p').length > 0) return;
    const text = $el.text().replace(/\s+/g, ' ').trim();
    if (!text || text.length > 65 || !RELATED_HEADING_REGEX.test(text)) return;

    const $parent = $el.parent();
    if ($parent.length && !$parent.is($container) && !$parent.is('body, html')) {
      const hasLinkedImages = $parent.find('a img').toArray().some((imgEl) =>
        isImageWrappedInDifferentArticleLink($, $(imgEl), pageUrl)
      );
      const hasOtherArticleLinks = $parent.find('a[href]').toArray().some((aEl) =>
        isAnchorToDifferentArticle($, $(aEl), pageUrl)
      );
      const parentTextLen = $parent.text().replace(/\s+/g, ' ').trim().length;
      if ((hasLinkedImages || hasOtherArticleLinks) && parentTextLen < 2500) {
        $parent.remove();
        return;
      }
    }

    // If the heading sits directly inside $container followed by a list/grid of linked thumbnails, remove heading + that list
    const $next = $el.next();
    if ($next.length && !$next.is('p')) {
      const nextHasLinkedImages = $next.find('a img').toArray().some((imgEl) =>
        isImageWrappedInDifferentArticleLink($, $(imgEl), pageUrl)
      );
      if (nextHasLinkedImages) {
        $next.remove();
        $el.remove();
      }
    }
  });
}

function normalizeArticleBasePath(pathname: string): string {
  const withoutPageSeg = pathname.replace(/\/page\/(\d+)\/?$/i, (full, num) => {
    const n = parseInt(num, 10);
    return n >= 1 && n <= 50 ? '' : full;
  });
  return withoutPageSeg
    .replace(/\/(\d+)\/?$/, (full, num) => {
      const n = parseInt(num, 10);
      return n >= 1 && n <= 50 ? '' : full;
    })
    .replace(/\/+$/, '')
    .toLowerCase();
}

function isSameArticleUrl(urlA: URL, urlB: URL): boolean {
  if (!isSameWebsiteDomain(urlA.hostname, urlB.hostname)) return false;
  return normalizeArticleBasePath(urlA.pathname) === normalizeArticleBasePath(urlB.pathname);
}

function isAnchorToDifferentArticle(
  $: cheerio.CheerioAPI,
  $a: ReturnType<cheerio.CheerioAPI>,
  pageUrl: string
): boolean {
  const rawHref = ($a.attr('href') ?? '').trim();
  if (
    !rawHref ||
    rawHref.startsWith('#') ||
    rawHref.startsWith('javascript:') ||
    rawHref.startsWith('mailto:') ||
    rawHref.startsWith('tel:')
  ) {
    return false;
  }

  let linkUrl: URL;
  let currentUrl: URL;
  try {
    currentUrl = new URL(pageUrl);
    linkUrl = new URL(rawHref, pageUrl);
  } catch {
    return false;
  }

  if (linkUrl.protocol !== 'http:' && linkUrl.protocol !== 'https:') {
    return false;
  }

  // Lightbox / direct full-size image links are valid article image links
  if (IMAGE_FILE_EXT_REGEX.test(linkUrl.pathname)) {
    return false;
  }

  // WordPress attachment links on the same site are valid image links
  if (
    isSameWebsiteDomain(linkUrl.hostname, currentUrl.hostname) &&
    (linkUrl.searchParams.has('attachment_id') || /\/attachment\//i.test(linkUrl.pathname))
  ) {
    return false;
  }

  // Same article (e.g. anchor or pagination link of this exact article)
  if (isSameArticleUrl(linkUrl, currentUrl)) {
    return false;
  }

  // Pinterest "Pin it" wrapper inside recipe cards (not another article)
  const linkHost = linkUrl.hostname.toLowerCase().replace(/^www\./, '');
  if (
    (linkHost.endsWith('pinterest.com') || linkHost.endsWith('pin.it')) &&
    linkUrl.pathname.toLowerCase().includes('/pin/create')
  ) {
    return false;
  }

  return true;
}

function isImageWrappedInDifferentArticleLink(
  $: cheerio.CheerioAPI,
  $img: ReturnType<cheerio.CheerioAPI>,
  pageUrl: string
): boolean {
  const $anchor = $img.closest('a[href]');
  if (!$anchor.length) return false;
  return isAnchorToDifferentArticle($, $anchor, pageUrl);
}

function upgradeToHighResUrl(rawUrl: string): string {
  return rawUrl.replace(/-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp|gif|avif)(?:\?|$))/i, '');
}

function hasWpSizeSuffix(rawUrl: string): boolean {
  return /-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp|gif|avif)(?:\?|$))/i.test(rawUrl);
}

function getCanonicalImageKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = upgradeToHighResUrl(parsed.pathname).toLowerCase();
    // Strip resize/tracking query params for dedup while keeping distinguishing params (like id/v)
    const dropParams = new Set([
      'w',
      'h',
      'width',
      'height',
      'resize',
      'fit',
      'crop',
      'ssl',
      'quality',
      'q',
      'strip',
      'auto',
      'fm',
      'format',
      'dpr',
      'utm_source',
      'utm_medium',
      'utm_campaign',
      'utm_content',
      'utm_term',
    ]);
    const kept: string[] = [];
    parsed.searchParams.forEach((value, key) => {
      if (!dropParams.has(key.toLowerCase())) {
        kept.push(`${key.toLowerCase()}=${value}`);
      }
    });
    kept.sort();
    return `${host}${path}${kept.length ? `?${kept.join('&')}` : ''}`;
  } catch {
    return upgradeToHighResUrl(rawUrl).toLowerCase();
  }
}

function parseDimensionsFromUrl(imgUrl: string): { width: number; height: number } | null {
  const wpMatch = imgUrl.match(/-(\d{2,4})x(\d{2,4})(?=\.(?:jpe?g|png|webp|gif|avif)(?:\?|$))/i);
  if (wpMatch) {
    return { width: parseInt(wpMatch[1], 10), height: parseInt(wpMatch[2], 10) };
  }
  try {
    const parsed = new URL(imgUrl);
    const resize = parsed.searchParams.get('resize');
    if (resize) {
      const m = resize.match(/^(\d+)[,x](\d+)$/);
      if (m) return { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
    }
    const w = parseInt(parsed.searchParams.get('w') || parsed.searchParams.get('width') || '', 10);
    const h = parseInt(parsed.searchParams.get('h') || parsed.searchParams.get('height') || '', 10);
    const s = parseInt(parsed.searchParams.get('s') || '', 10);
    if (s > 0) return { width: s, height: s };
    if (w > 0 || h > 0) return { width: w || 0, height: h || 0 };
  } catch {
    // ignore
  }
  return null;
}

const BLOCKED_IMAGE_URL_SUBSTRINGS = [
  'doubleclick',
  'googlesyndication',
  'googleadservices',
  'facebook.com/tr',
  'pixel.wp.com',
  'stats.wp.com',
  'quantserve',
  'scorecardresearch',
  'adservice',
  'adserver',
  'taboola',
  'outbrain',
  'mgid.com',
  'revcontent',
  'gravatar.com',
  'wp-includes/images/smilies',
  's.w.org/images/core/emoji',
  '/ads/',
  '/ad/',
  '/advert/',
  '/banners/',
  '/avatars/',
  '/icons/',
  '/logos/',
  '/sprites/',
  '/badges/',
  'site-logo',
  'placeholder',
  'lazyload',
  'lazy-load',
  'transparent.png',
  'transparent.gif',
  'blank.gif',
  'blank.png',
  'grey.gif',
  'gray.gif',
  'spacer.gif',
  'spacer.png',
  '1x1.',
  '1x1-',
  '1x1_',
];

const BLOCKED_IMAGE_TOKEN_REGEX =
  /(?:^|[\W_])(avatar|gravatar|emoji|smiley|wp-smiley|favicon|logo|icon|badge|spinner|loader|preloader|pixel|spacer|tracker|tracking|sprite|site-icon)(?:$|[\W_])/i;

function isLikelyUsefulImage(imgUrl: string, alt: string, className = ''): boolean {
  const lower = imgUrl.toLowerCase().trim();
  const lowerAlt = alt.toLowerCase();
  const lowerClass = className.toLowerCase();

  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return false;
  if (lower.startsWith('data:')) return false;
  if (lower.endsWith('.svg') || lower.includes('.svg?') || lower.endsWith('.ico') || lower.includes('.ico?')) {
    return false;
  }

  if (BLOCKED_IMAGE_URL_SUBSTRINGS.some((pat) => lower.includes(pat))) {
    return false;
  }

  let filename = lower;
  try {
    const parsed = new URL(imgUrl);
    filename = parsed.pathname.split('/').pop() ?? lower;
  } catch {
    // keep raw
  }

  if (BLOCKED_IMAGE_TOKEN_REGEX.test(filename)) return false;
  if (BLOCKED_IMAGE_TOKEN_REGEX.test(lowerClass)) return false;
  if (
    /(?:^|[\W_])(avatar|gravatar|logo|favicon|site-icon|tracking pixel|emoji)(?:$|[\W_])/i.test(lowerAlt)
  ) {
    return false;
  }

  // Reject explicit tiny thumbnail query sizes (e.g. ?w=32, ?s=64)
  const isUpgradeableWp = hasWpSizeSuffix(imgUrl);
  if (!isUpgradeableWp) {
    const urlDims = parseDimensionsFromUrl(imgUrl);
    if (urlDims) {
      if ((urlDims.width > 0 && urlDims.width < 120) || (urlDims.height > 0 && urlDims.height < 120)) {
        return false;
      }
    }
  }

  return true;
}

function pickBestSrcsetUrl(
  srcset: string | undefined,
  pageUrl: string
): { url: string; maxWidth: number } | null {
  if (!srcset) return null;
  const candidates = srcset
    .split(/,(?=\s*(?:https?:\/\/|\/|\.\/|\.\.\/|[^,\s]+\.(?:jpe?g|png|webp|gif|avif)))/i)
    .map((entry) => entry.trim().split(/\s+/))
    .filter((parts) => Boolean(parts[0]) && !parts[0].toLowerCase().startsWith('data:'))
    .map((parts) => {
      const rawUrl = parts[0];
      const descriptor = (parts[1] ?? '').toLowerCase();
      let weight = 0;
      if (descriptor.endsWith('w')) {
        weight = parseInt(descriptor, 10) || 0;
      } else if (descriptor.endsWith('x')) {
        weight = Math.round((parseFloat(descriptor) || 1) * 1000);
      } else {
        const dims = parseDimensionsFromUrl(rawUrl);
        if (dims?.width) weight = dims.width;
      }
      let resolved = rawUrl;
      try {
        resolved = new URL(rawUrl, pageUrl).toString();
      } catch {
        // keep raw
      }
      return { url: resolved, weight };
    })
    .filter((c) => c.url.startsWith('http://') || c.url.startsWith('https://'))
    .sort((a, b) => b.weight - a.weight);

  if (!candidates[0]) return null;
  return { url: candidates[0].url, maxWidth: candidates[0].weight };
}

function extractSpacedText($: cheerio.CheerioAPI, $root: ReturnType<cheerio.CheerioAPI>): string {
  const parts: string[] = [];

  const visit = (node: unknown) => {
    const n = node as { type?: string; data?: string; tagName?: string; children?: unknown[] };
    if (!n) return;
    if (n.type === 'text') {
      const txt = (n.data ?? '').replace(/\s+/g, ' ');
      if (txt.trim()) {
        parts.push(txt.trim());
      }
      return;
    }
    if (n.type === 'tag') {
      const tag = (n.tagName ?? '').toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'svg' || tag === 'button' || tag === 'input') {
        return;
      }
      if (Array.isArray(n.children)) {
        for (const child of n.children) {
          visit(child);
        }
      }
    }
  };

  $root.contents().each((_, child) => {
    visit(child);
  });

  return parts
    .join(' ')
    .replace(/\s+([,.;:!?)\]])/g, '$1')
    .replace(/([(\[])\s+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatIsoDuration(iso: string | undefined): string {
  if (!iso || typeof iso !== 'string') return '';
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return iso;
  const h = match[1] ? `${match[1]} h` : '';
  const m = match[2] ? `${match[2]} min` : '';
  const s = match[3] ? `${match[3]} s` : '';
  return [h, m, s].filter(Boolean).join(' ') || iso;
}

function extractInstructionTexts(instructions: unknown): string[] {
  if (!instructions) return [];
  if (typeof instructions === 'string') {
    return instructions
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (Array.isArray(instructions)) {
    const out: string[] = [];
    for (const item of instructions) {
      if (typeof item === 'string') {
        if (item.trim()) out.push(item.trim());
      } else if (item && typeof item === 'object') {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === 'string' && obj.text.trim()) {
          out.push(obj.text.trim());
        } else if (Array.isArray(obj.itemListElement)) {
          out.push(...extractInstructionTexts(obj.itemListElement));
        }
      }
    }
    return out;
  }
  return [];
}

function findJsonLdByType(node: unknown, typeMatcher: (t: string) => boolean): Record<string, unknown> | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findJsonLdByType(item, typeMatcher);
      if (found) return found;
    }
    return null;
  }
  const obj = node as Record<string, unknown>;
  const rawType = obj['@type'];
  const types = Array.isArray(rawType) ? rawType : [rawType];
  if (types.some((t) => typeof t === 'string' && typeMatcher(t.toLowerCase()))) {
    return obj;
  }
  if (obj['@graph']) {
    return findJsonLdByType(obj['@graph'], typeMatcher);
  }
  return null;
}

function extractJsonLdImageUrl(imageField: unknown): string | null {
  if (!imageField) return null;
  if (typeof imageField === 'string') return imageField.trim() || null;
  if (Array.isArray(imageField)) {
    for (const item of imageField) {
      const found = extractJsonLdImageUrl(item);
      if (found) return found;
    }
    return null;
  }
  if (typeof imageField === 'object') {
    const obj = imageField as Record<string, unknown>;
    if (typeof obj.url === 'string' && obj.url.trim()) return obj.url.trim();
    if (typeof obj.contentUrl === 'string' && obj.contentUrl.trim()) return obj.contentUrl.trim();
  }
  return null;
}

function extractArticleImageFromJsonLd($: cheerio.CheerioAPI): string | null {
  const scripts = $('script[type="application/ld+json"]').toArray();
  for (const script of scripts) {
    const raw = $(script).html()?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const article = findJsonLdByType(
        parsed,
        (t) =>
          t === 'article' ||
          t === 'newsarticle' ||
          t === 'blogposting' ||
          t === 'recipe' ||
          t === 'webpage'
      );
      const url = article ? extractJsonLdImageUrl(article.image) : null;
      if (url) return url;
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return null;
}

interface ParsedJsonLdRecipe {
  textSummary: string;
  blocks: ArticleBlock[];
}

function extractStructuredRecipe($: cheerio.CheerioAPI): ParsedJsonLdRecipe | null {
  const scripts = $('script[type="application/ld+json"]').toArray();
  for (const script of scripts) {
    const raw = $(script).html()?.trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const recipe = findJsonLdByType(parsed, (t) => t === 'recipe');
      if (!recipe) continue;

      const lines: string[] = ['[STRUCTURED RECIPE DATA FROM SOURCE]'];
      const blocks: ArticleBlock[] = [];
      const metaParts: string[] = [];

      if (typeof recipe.name === 'string' && recipe.name.trim()) {
        lines.push(`Recipe Name: ${recipe.name.trim()}`);
        blocks.push({ type: 'h2', text: recipe.name.trim(), keepTogether: true });
      }
      if (recipe.prepTime) {
        const val = formatIsoDuration(String(recipe.prepTime));
        lines.push(`Prep Time: ${val}`);
        metaParts.push(`Prep: ${val}`);
      }
      if (recipe.cookTime) {
        const val = formatIsoDuration(String(recipe.cookTime));
        lines.push(`Cook Time: ${val}`);
        metaParts.push(`Cook: ${val}`);
      }
      if (recipe.totalTime) {
        const val = formatIsoDuration(String(recipe.totalTime));
        lines.push(`Total Time: ${val}`);
        metaParts.push(`Total: ${val}`);
      }
      if (recipe.recipeYield) {
        const y = Array.isArray(recipe.recipeYield) ? recipe.recipeYield[0] : recipe.recipeYield;
        lines.push(`Servings / Yield: ${String(y)}`);
        metaParts.push(`Servings: ${String(y)}`);
      }
      if (metaParts.length > 0) {
        blocks.push({ type: 'p', text: metaParts.join(' · '), keepTogether: true });
      }

      if (Array.isArray(recipe.recipeIngredient) && recipe.recipeIngredient.length > 0) {
        const ingItems = recipe.recipeIngredient.map((i) => String(i).trim()).filter(Boolean);
        if (ingItems.length > 0) {
          lines.push('Ingredients:');
          ingItems.forEach((ing) => lines.push(`- ${ing}`));
          blocks.push({ type: 'h3', text: 'Ingredients', keepTogether: true });
          blocks.push({ type: 'ul', items: ingItems, keepTogether: true });
        }
      }

      const steps = extractInstructionTexts(recipe.recipeInstructions);
      if (steps.length > 0) {
        lines.push('Instructions:');
        steps.forEach((step, idx) => lines.push(`${idx + 1}. ${step}`));
        blocks.push({ type: 'h3', text: 'Instructions', keepTogether: true });
        blocks.push({ type: 'ol', items: steps, keepTogether: true });
      }

      if (lines.length > 2) {
        return { textSummary: lines.join('\n'), blocks };
      }
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return null;
}

function getPictureSrcsetCandidates(
  $: cheerio.CheerioAPI,
  $img: ReturnType<cheerio.CheerioAPI>
): string[] {
  const candidates: string[] = [];
  const $picture = $img.closest('picture');
  if ($picture.length) {
    $picture.find('source').each((_, srcEl) => {
      const $src = $(srcEl);
      const type = ($src.attr('type') ?? '').toLowerCase();
      if (type.includes('svg')) return;
      const ss = $src.attr('data-srcset') || $src.attr('data-lazy-srcset') || $src.attr('srcset');
      if (ss) candidates.push(ss);
    });
  }
  const imgSrcset =
    $img.attr('data-srcset') || $img.attr('data-lazy-srcset') || $img.attr('srcset');
  if (imgSrcset) candidates.push(imgSrcset);
  return candidates;
}

function isPlaceholderDataUrl(raw: string | undefined): boolean {
  if (!raw) return true;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed.startsWith('data:')) return true;
  return false;
}

function resolveContentImage(
  $: cheerio.CheerioAPI,
  $img: ReturnType<cheerio.CheerioAPI>,
  pageUrl: string,
  fallbackTitle: string,
  options?: { allowWrappedExternalLink?: boolean }
): { url: string; alt: string; estimatedSize: number } | null {
  if (isHiddenElement($img)) return null;

  // Skip images wrapped in a link pointing to a different article
  if (!options?.allowWrappedExternalLink && isImageWrappedInDifferentArticleLink($, $img, pageUrl)) {
    return null;
  }

  const widthAttr = parseInt($img.attr('width') ?? '', 10);
  const heightAttr = parseInt($img.attr('height') ?? '', 10);
  const className = $img.attr('class') ?? '';

  // Reject explicit tracking pixels (1x1 or tiny icons) immediately
  if ((widthAttr > 0 && widthAttr <= 2) || (heightAttr > 0 && heightAttr <= 2)) {
    return null;
  }

  // Pick the largest candidate across <picture><source> and <img> srcset
  let srcsetBest: { url: string; maxWidth: number } | null = null;
  for (const ss of getPictureSrcsetCandidates($, $img)) {
    const candidate = pickBestSrcsetUrl(ss, pageUrl);
    if (candidate && (!srcsetBest || candidate.maxWidth > srcsetBest.maxWidth)) {
      srcsetBest = candidate;
    }
  }

  const highResAttrs = [
    $img.attr('data-orig-file'),
    $img.attr('data-large-file'),
    $img.attr('data-full-url'),
    $img.attr('data-hi-res-src'),
    $img.attr('data-zoom-image'),
    $img.attr('data-original'),
    $img.attr('data-lazy-src'),
    $img.attr('data-src'),
    $img.attr('data-actualsrc'),
    $img.attr('src'),
  ];
  const lazyOrSrc = highResAttrs.find((v) => v && !isPlaceholderDataUrl(v));

  let chosenRaw: string | undefined;
  // Prefer explicit full-size WP/lazy attribute when present, otherwise highest-res srcset candidate
  const explicitFullAttr = [
    $img.attr('data-orig-file'),
    $img.attr('data-large-file'),
    $img.attr('data-full-url'),
    $img.attr('data-hi-res-src'),
  ].find((v) => v && !isPlaceholderDataUrl(v));

  if (explicitFullAttr) {
    chosenRaw = explicitFullAttr;
  } else if (srcsetBest && srcsetBest.maxWidth >= 300) {
    chosenRaw = srcsetBest.url;
  } else {
    chosenRaw = lazyOrSrc || srcsetBest?.url;
  }

  if (!chosenRaw || isPlaceholderDataUrl(chosenRaw)) return null;

  const upgradeableWp = hasWpSizeSuffix(chosenRaw);
  const srcsetHasLarge = Boolean(srcsetBest && srcsetBest.maxWidth >= 150);
  if (!srcsetHasLarge && !upgradeableWp) {
    if ((widthAttr > 0 && widthAttr < 120) || (heightAttr > 0 && heightAttr < 120)) {
      return null;
    }
  }
  if (srcsetBest && srcsetBest.maxWidth > 0 && srcsetBest.maxWidth < 120 && !upgradeableWp && !explicitFullAttr) {
    return null;
  }

  try {
    const resolved = new URL(chosenRaw.trim(), pageUrl).toString();
    const upgraded = upgradeToHighResUrl(resolved);
    const alt = ($img.attr('alt') || $img.attr('title') || fallbackTitle).trim() || fallbackTitle;
    if (!isLikelyUsefulImage(upgraded, alt, className)) {
      return null;
    }

    let estimatedSize = 0;
    const origSize = ($img.attr('data-orig-size') ?? '').match(/^(\d+),(\d+)$/);
    if (origSize) {
      estimatedSize = parseInt(origSize[1], 10) * parseInt(origSize[2], 10);
    } else if (srcsetBest && srcsetBest.maxWidth > 0) {
      estimatedSize = srcsetBest.maxWidth * srcsetBest.maxWidth;
    } else if (widthAttr > 0 && heightAttr > 0) {
      estimatedSize = widthAttr * heightAttr;
    } else if (widthAttr > 0) {
      estimatedSize = widthAttr * widthAttr;
    } else {
      const urlDims = parseDimensionsFromUrl(resolved);
      if (urlDims && urlDims.width > 0 && urlDims.height > 0) {
        estimatedSize = urlDims.width * urlDims.height;
      } else if (urlDims && urlDims.width > 0) {
        estimatedSize = urlDims.width * urlDims.width;
      }
    }

    return { url: upgraded, alt, estimatedSize };
  } catch {
    return null;
  }
}

function extractMainFeaturedImage(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  title: string
): ScrapedImage | null {
  const tryMetaUrl = (
    rawUrl: string | undefined | null,
    origin: ScrapedImage['sourceOrigin']
  ): ScrapedImage | null => {
    if (!rawUrl || isPlaceholderDataUrl(rawUrl)) return null;
    try {
      const resolved = new URL(rawUrl.trim(), pageUrl).toString();
      const upgraded = upgradeToHighResUrl(resolved);
      if (!isLikelyUsefulImage(upgraded, title)) return null;
      return {
        url: upgraded,
        alt: title,
        sourceOrigin: origin,
        estimatedSize: 0,
        isFeatured: true,
      };
    } catch {
      return null;
    }
  };

  // Priority 1: og:image (article's declared primary image)
  const ogSecure = tryMetaUrl($('meta[property="og:image:secure_url"]').attr('content'), 'og');
  if (ogSecure) return ogSecure;
  const ogImg = tryMetaUrl($('meta[property="og:image"]').attr('content'), 'og');
  if (ogImg) return ogImg;

  // Priority 2: WordPress featured image inside the main post (outside related/sidebar/footer)
  for (const sel of WP_FEATURED_IMAGE_SELECTORS) {
    const matched = $(sel).toArray();
    for (const el of matched) {
      const $img = $(el);
      if ($img.closest(NON_ARTICLE_ANCESTOR_FOR_FEATURED).length > 0) continue;
      // Skip if wrapped in a link to a different article
      const resolved = resolveContentImage($, $img, pageUrl, title);
      if (resolved) {
        return {
          url: resolved.url,
          alt: resolved.alt,
          sourceOrigin: 'featured',
          estimatedSize: resolved.estimatedSize,
          isFeatured: true,
        };
      }
    }
  }

  // Priority 3: JSON-LD Article/BlogPosting/Recipe image
  const jsonLdImg = tryMetaUrl(extractArticleImageFromJsonLd($), 'featured');
  if (jsonLdImg) return jsonLdImg;

  // Priority 4: twitter:image fallback (single image only)
  const twCandidates = [
    $('meta[name="twitter:image"]').attr('content'),
    $('meta[property="twitter:image"]').attr('content'),
    $('meta[name="twitter:image:src"]').attr('content'),
  ];
  for (const tw of twCandidates) {
    const candidate = tryMetaUrl(tw, 'twitter');
    if (candidate) return candidate;
  }

  return null;
}

function isRecipeHeadingText(text: string): 'ingredients' | 'instructions' | null {
  const lower = text.toLowerCase();
  if (/(ingredient|surovin|ingredienc|přísad|prisad|zutaten|ingrédient|co budete potřebovat)/i.test(lower)) {
    return 'ingredients';
  }
  if (/(instruction|method|direction|postup|příprav|priprav|jak na to|zubereitung|préparation)/i.test(lower)) {
    return 'instructions';
  }
  return null;
}

function markRecipeKeepTogether(blocks: ArticleBlock[]): boolean {
  let ingredientsStart = -1;
  let instructionsHeading = -1;
  let instructionsEnd = -1;

  for (let i = 0; i < blocks.length; i += 1) {
    const b = blocks[i];
    if (b.keepTogether) {
      return true;
    }
    if (b.type === 'h2' || b.type === 'h3') {
      const kind = isRecipeHeadingText(b.text ?? '');
      if (kind === 'ingredients' && ingredientsStart === -1) {
        ingredientsStart = i;
      } else if (kind === 'instructions' && ingredientsStart !== -1 && instructionsHeading === -1) {
        instructionsHeading = i;
        let j = i + 1;
        while (j < blocks.length && blocks[j].type !== 'h2') {
          j += 1;
        }
        instructionsEnd = j;
        break;
      }
    }
  }

  if (ingredientsStart !== -1 && instructionsEnd > ingredientsStart) {
    for (let i = ingredientsStart; i < instructionsEnd; i += 1) {
      blocks[i] = { ...blocks[i], keepTogether: true };
    }
    return true;
  }
  return false;
}

const RECIPE_PLUGIN_CARD_SELECTOR =
  '.wprm-recipe-container, .wprm-recipe, .tasty-recipes, .tasty-recipe-card, .mv-create-card';

function extractRecipePluginBlocks(
  $: cheerio.CheerioAPI,
  $card: ReturnType<cheerio.CheerioAPI>,
  pageUrl: string,
  fallbackTitle: string,
  onImage: (resolved: { url: string; alt: string; estimatedSize: number }, caption?: string) => void
): ArticleBlock[] {
  const blocks: ArticleBlock[] = [];

  const titleEl = $card.find('.wprm-recipe-name, .tasty-recipes-title, .mv-create-title, h2, h3').first();
  const recipeTitle = titleEl.text().replace(/\s+/g, ' ').trim();
  if (recipeTitle) {
    blocks.push({ type: 'h2', text: recipeTitle, keepTogether: true });
  }

  const cardImg = $card
    .find('.wprm-recipe-image img, .tasty-recipes-image img, .mv-create-image img, .mv-create-pin-button img')
    .first();
  if (cardImg.length) {
    const resolved = resolveContentImage($, cardImg, pageUrl, recipeTitle || fallbackTitle);
    if (resolved) {
      onImage(resolved);
      blocks.push({
        type: 'img',
        imageUrl: resolved.url,
        alt: resolved.alt,
      });
    }
  }

  const summaryText = $card
    .find('.wprm-recipe-summary, .tasty-recipes-description, .mv-create-description')
    .first()
    .text()
    .replace(/\s+/g, ' ')
    .trim();
  if (summaryText) {
    blocks.push({ type: 'p', text: summaryText, keepTogether: true });
  }

  const detailsParts: string[] = [];
  $card
    .find(
      '.wprm-recipe-time-container, .wprm-recipe-servings-container, .tasty-recipes-details li, .mv-create-time-item'
    )
    .each((_, el) => {
      const txt = extractSpacedText($, $(el));
      if (txt && txt.length <= 80 && !detailsParts.includes(txt)) {
        detailsParts.push(txt);
      }
    });
  if (detailsParts.length > 0) {
    blocks.push({ type: 'p', text: detailsParts.join(' · '), keepTogether: true });
  }

  const $ingContainer = $card
    .find('.wprm-recipe-ingredients-container, .tasty-recipes-ingredients, .tasty-recipe-ingredients, .mv-create-ingredients')
    .first();

  if ($ingContainer.length) {
    const ingHeading =
      $ingContainer.find('.wprm-recipe-ingredients-header, h2, h3').first().text().replace(/\s+/g, ' ').trim() ||
      'Ingredients';
    blocks.push({ type: 'h3', text: ingHeading, keepTogether: true });

    const $groups = $ingContainer.find('.wprm-recipe-ingredient-group, .mv-create-ingredients-group');
    if ($groups.length > 0) {
      $groups.each((_, grp) => {
        const $grp = $(grp);
        const grpTitle = $grp.find('.wprm-recipe-group-name, h4').first().text().replace(/\s+/g, ' ').trim();
        if (grpTitle) {
          blocks.push({ type: 'h3', text: grpTitle, keepTogether: true });
        }
        const items: string[] = [];
        $grp.find('li').each((__, li) => {
          const itemTxt = extractSpacedText($, $(li));
          if (itemTxt) items.push(itemTxt);
        });
        if (items.length > 0) {
          blocks.push({ type: 'ul', items, keepTogether: true });
        }
      });
    } else {
      const items: string[] = [];
      $ingContainer.find('li').each((_, li) => {
        const itemTxt = extractSpacedText($, $(li));
        if (itemTxt) items.push(itemTxt);
      });
      if (items.length === 0) {
        $ingContainer.find('p').each((_, pEl) => {
          const itemTxt = extractSpacedText($, $(pEl));
          if (itemTxt) items.push(itemTxt);
        });
      }
      if (items.length > 0) {
        blocks.push({ type: 'ul', items, keepTogether: true });
      }
    }
  }

  const $instContainer = $card
    .find(
      '.wprm-recipe-instructions-container, .tasty-recipes-instructions, .tasty-recipe-instructions, .mv-create-instructions'
    )
    .first();

  if ($instContainer.length) {
    const instHeading =
      $instContainer.find('.wprm-recipe-instructions-header, h2, h3').first().text().replace(/\s+/g, ' ').trim() ||
      'Instructions';
    blocks.push({ type: 'h3', text: instHeading, keepTogether: true });

    const $groups = $instContainer.find('.wprm-recipe-instruction-group, .mv-create-instructions-group');
    const processInstructionScope = ($scope: ReturnType<cheerio.CheerioAPI>) => {
      const items: string[] = [];
      const stepImgs: Array<{ url: string; alt: string; estimatedSize: number }> = [];
      $scope.find('li').each((_, li) => {
        const $li = $(li);
        $li.find('img').each((__, imgEl) => {
          const resolved = resolveContentImage($, $(imgEl), pageUrl, recipeTitle || fallbackTitle);
          if (resolved) stepImgs.push(resolved);
        });
        const $textEl = $li.find('.wprm-recipe-instruction-text').first();
        const stepTxt = extractSpacedText($, $textEl.length ? $textEl : $li);
        if (stepTxt) items.push(stepTxt);
      });
      if (items.length === 0) {
        $scope.find('p').each((_, pEl) => {
          const stepTxt = extractSpacedText($, $(pEl));
          if (stepTxt) items.push(stepTxt);
        });
      }
      if (items.length > 0) {
        blocks.push({ type: 'ol', items, keepTogether: true });
      }
      for (const img of stepImgs) {
        onImage(img);
        blocks.push({ type: 'img', imageUrl: img.url, alt: img.alt });
      }
    };

    if ($groups.length > 0) {
      $groups.each((_, grp) => {
        const $grp = $(grp);
        const grpTitle = $grp.find('.wprm-recipe-group-name, h4').first().text().replace(/\s+/g, ' ').trim();
        if (grpTitle) {
          blocks.push({ type: 'h3', text: grpTitle, keepTogether: true });
        }
        processInstructionScope($grp);
      });
    } else {
      processInstructionScope($instContainer);
    }
  }

  const $notes = $card.find('.wprm-recipe-notes-container, .tasty-recipes-notes, .mv-create-notes').first();
  if ($notes.length) {
    const notesHeading = $notes.find('h2, h3, h4').first().text().replace(/\s+/g, ' ').trim();
    const notesBody = $notes
      .find('.wprm-recipe-notes, p')
      .map((_, p) => $(p).text().replace(/\s+/g, ' ').trim())
      .get()
      .filter(Boolean);
    if (notesBody.length > 0) {
      if (notesHeading) blocks.push({ type: 'h3', text: notesHeading });
      for (const line of notesBody) {
        blocks.push({ type: 'p', text: line });
      }
    }
  }

  return blocks;
}

function getCurrentPageNumber(parsed: URL, fallbackPageNum: number): number {
  const qPage = parsed.searchParams.get('page') || parsed.searchParams.get('paged');
  if (qPage && /^\d+$/.test(qPage)) {
    const n = parseInt(qPage, 10);
    if (n >= 1 && n <= 50) return n;
  }
  const pageSegMatch = parsed.pathname.match(/\/page\/(\d+)\/?$/i);
  if (pageSegMatch) {
    const n = parseInt(pageSegMatch[1], 10);
    if (n >= 1 && n <= 50) return n;
  }
  const pathMatch = parsed.pathname.match(/\/(\d+)\/?$/);
  if (pathMatch) {
    const n = parseInt(pathMatch[1], 10);
    if (n >= 1 && n <= 50) return n;
  }
  return fallbackPageNum;
}

function isSameArticlePaginationUrl(
  currentParsed: URL,
  candidateParsed: URL,
  expectedNextNum: number
): boolean {
  if (expectedNextNum < 2 || expectedNextNum > 50) {
    return false;
  }
  if (!isSameWebsiteDomain(currentParsed.hostname, candidateParsed.hostname)) {
    return false;
  }

  const currentBase = normalizeArticleBasePath(currentParsed.pathname);
  const candidateBase = normalizeArticleBasePath(candidateParsed.pathname);
  if (currentBase !== candidateBase) {
    return false;
  }

  // Case 1: ?page=N or ?paged=N on the exact same article path
  const qPage = candidateParsed.searchParams.get('page') || candidateParsed.searchParams.get('paged');
  if (qPage && qPage === String(expectedNextNum)) {
    return true;
  }

  // Case 2: /article-slug/page/N/
  const pageSegMatch = candidateParsed.pathname.match(/\/page\/(\d+)\/?$/i);
  if (pageSegMatch && pageSegMatch[1] === String(expectedNextNum)) {
    return true;
  }

  // Case 3: /article-slug/N/
  const trailingNumMatch = candidateParsed.pathname.match(/\/(\d+)\/?$/);
  if (trailingNumMatch && trailingNumMatch[1] === String(expectedNextNum)) {
    return true;
  }

  return false;
}

const POST_NAVIGATION_ANCESTOR_SELECTOR = [
  '.post-navigation',
  '.posts-navigation',
  '.single-post-nav',
  '.nav-previous',
  '.nav-next',
  '.next-post',
  '.prev-post',
  '.previous-post',
  '.next-article',
  '.prev-article',
  '.related',
  '.related-posts',
  '.related-articles',
  '.yarpp-related',
  '.jp-relatedposts',
  '.crp_related',
  '.sidebar',
  '#sidebar',
  'aside',
  'footer',
  '.comments',
  '#comments',
].join(', ');

function findNextPageUrl(
  $: cheerio.CheerioAPI,
  pageUrl: string,
  currentPageNum: number
): string | null {
  let currentParsed: URL;
  try {
    currentParsed = new URL(pageUrl);
  } catch {
    return null;
  }

  const nextNum = currentPageNum + 1;

  const validateSameArticleNext = (href: string | undefined): string | null => {
    if (!href) return null;
    const trimmed = href.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:')) return null;
    try {
      const candidate = new URL(trimmed, pageUrl);
      candidate.hash = '';
      if (candidate.protocol !== 'http:' && candidate.protocol !== 'https:') return null;
      if (candidate.toString() === currentParsed.toString()) return null;
      // STRICT: only accept URLs that are genuinely the next page of THIS SAME article
      if (!isSameArticlePaginationUrl(currentParsed, candidate, nextNum)) {
        return null;
      }
      return candidate.toString();
    } catch {
      return null;
    }
  };

  // 1. In-article pagination containers (.page-links, .post-nav-links, .post-pages, etc.)
  const paginationContainers = $(
    '.page-links a, .post-nav-links a, .post-pages a, .post-pagination a, .entry-pagination a, .pagination a, .page-numbers a, .pager a, nav[aria-label*="page" i] a'
  ).toArray();

  for (const el of paginationContainers) {
    const $el = $(el);
    if ($el.closest(POST_NAVIGATION_ANCESTOR_SELECTOR).length > 0) continue;
    const candidate = validateSameArticleNext($el.attr('href'));
    if (candidate) return candidate;
  }

  // 2. rel="next" ONLY if it passes the strict same-article pagination check (never "next post"!)
  const relNextHref = $('link[rel="next"]').attr('href') || $('a[rel="next"]').attr('href');
  const relNext = validateSameArticleNext(relNextHref);
  if (relNext) return relNext;

  // 3. Explicit same-article next-page anchor anywhere inside the article body
  const articleAnchors = $(
    '[itemprop="articleBody"] a, .entry-content a, .post-content a, .article-content a, article a'
  ).toArray();
  for (const el of articleAnchors) {
    const $el = $(el);
    if ($el.closest(POST_NAVIGATION_ANCESTOR_SELECTOR).length > 0) continue;
    const candidate = validateSameArticleNext($el.attr('href'));
    if (candidate) return candidate;
  }

  return null;
}

function measureCleanCandidate(
  $: cheerio.CheerioAPI,
  $el: ReturnType<cheerio.CheerioAPI>
): { textLen: number; blockCount: number } {
  const $clone = cheerio.load(`<div id="__probe">${$el.html() ?? ''}</div>`, null, false);
  const $probe = $clone('#__probe');
  $probe.find(`${HARD_NOISE_SELECTORS}, ${STRUCTURAL_NOISE_SELECTORS}`).remove();
  const textLen = $probe.text().replace(/\s+/g, ' ').trim().length;
  const blockCount = $probe.find('p, h2, h3, ul, ol').length;
  return { textLen, blockCount };
}

function pickBestFromSelectors(
  $: cheerio.CheerioAPI,
  selectors: string[],
  minTextLen: number
): ReturnType<cheerio.CheerioAPI> | null {
  let bestEl: ReturnType<cheerio.CheerioAPI> | null = null;
  let bestScore = -1;

  for (const sel of selectors) {
    const matches = $(sel).toArray();
    for (const el of matches) {
      const $matched = $(el);
      if ($matched.is('html, body')) continue;
      if ($matched.closest(NON_ARTICLE_ANCESTOR_FOR_FEATURED).length > 0) continue;

      const { textLen, blockCount } = measureCleanCandidate($, $matched);
      if (textLen < minTextLen && !(blockCount >= 2 && textLen >= 40)) continue;

      const score = textLen + blockCount * 35;
      if (score > bestScore) {
        bestScore = score;
        bestEl = $matched;
      }
    }
  }

  return bestEl;
}

function selectMainContentContainer($: cheerio.CheerioAPI): ReturnType<cheerio.CheerioAPI> | null {
  // Tier 1: Dedicated article body containers (NEVER overridden by broader <article> or <main>)
  const tier1 = pickBestFromSelectors($, TIER1_ARTICLE_BODY_SELECTORS, 60);
  if (tier1) return tier1;

  // Tier 2: <article> element (only when no dedicated body container exists)
  const tier2 = pickBestFromSelectors($, TIER2_ARTICLE_SELECTORS, 80);
  if (tier2) return tier2;

  // Tier 3: <main> / [role="main"] (strictly cleaned; never fall back to <body>)
  const tier3 = pickBestFromSelectors($, TIER3_ARTICLE_SELECTORS, 100);
  if (tier3) return tier3;

  return null;
}

function extractPageData(
  html: string,
  pageUrl: string,
  currentPageNum: number,
  isFirstPage: boolean
): {
  title: string;
  description: string;
  paragraphs: string[];
  structuredBlocks: ArticleBlock[];
  hasRecipeData: boolean;
  images: ScrapedImage[];
  nextPageUrl: string | null;
} {
  const $ = cheerio.load(html);

  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() ?? '';
  const h1Title = $('h1').first().text().trim();
  const docTitle = $('title').text().trim();
  const title = ogTitle || h1Title || docTitle || 'Untitled Article';

  const rawDescription =
    $('meta[property="og:description"]').attr('content')?.trim() ||
    $('meta[name="description"]').attr('content')?.trim() ||
    '';
  const cleanedDescription = stripSourceUrlsFromText(rawDescription, pageUrl);
  const description =
    isPaginationText(cleanedDescription) || isSourceAttributionText(cleanedDescription)
      ? ''
      : cleanedDescription;

  const structuredRecipe = extractStructuredRecipe($);

  const images: ScrapedImage[] = [];
  const imageIndexByKey = new Map<string, number>();

  const pushImage = (
    rawUrl: string | undefined | null,
    alt: string,
    sourceOrigin: ScrapedImage['sourceOrigin'],
    estimatedSize = 0,
    caption?: string,
    markFeatured = false
  ): string | null => {
    if (!rawUrl) return null;
    try {
      const resolved = new URL(rawUrl.trim(), pageUrl).toString();
      const upgraded = upgradeToHighResUrl(resolved);
      if (!isLikelyUsefulImage(upgraded, alt)) return null;

      const key = getCanonicalImageKey(upgraded);
      const existingIdx = imageIndexByKey.get(key);
      if (existingIdx !== undefined) {
        const prev = images[existingIdx];
        if (estimatedSize > prev.estimatedSize) {
          prev.url = upgraded;
          prev.estimatedSize = estimatedSize;
        }
        if (markFeatured || sourceOrigin === 'og' || sourceOrigin === 'featured') {
          prev.isFeatured = true;
          if (sourceOrigin === 'og' || sourceOrigin === 'featured') {
            prev.sourceOrigin = sourceOrigin;
          }
        }
        if (!prev.caption && caption) {
          prev.caption = caption;
        }
        return prev.url;
      }

      imageIndexByKey.set(key, images.length);
      images.push({
        url: upgraded,
        alt: alt.trim() || title,
        caption,
        sourceOrigin,
        estimatedSize,
        isFeatured: markFeatured,
      });
      return upgraded;
    } catch {
      return null;
    }
  };

  // Detect next page URL before removing navigation elements (strictly same-article only!)
  const nextPageUrl = findNextPageUrl($, pageUrl, currentPageNum);

  // Extract ONLY the article's main featured image on Page 1 BEFORE stripping <header> / .post-thumbnail
  const mainFeaturedImage = isFirstPage ? extractMainFeaturedImage($, pageUrl, title) : null;
  if (mainFeaturedImage) {
    pushImage(
      mainFeaturedImage.url,
      mainFeaturedImage.alt,
      mainFeaturedImage.sourceOrigin,
      mainFeaturedImage.estimatedSize,
      undefined,
      true
    );
  }

  // Remove non-article blocks across the document before selecting the article container
  removeNoiseFromScope($);

  const container = selectMainContentContainer($);
  if (!container) {
    if (isFirstPage) {
      throw new Error(
        'Could not locate the main article body on this page. Please verify the URL points to an article page.'
      );
    }
    return {
      title,
      description,
      paragraphs: [],
      structuredBlocks: [],
      hasRecipeData: false,
      images: [],
      nextPageUrl: null,
    };
  }

  // Re-clean non-article blocks inside the chosen container (handles related widgets, ads, author boxes, etc.)
  removeNoiseFromScope($, container);
  removeRelatedHeadingBlocks($, container, pageUrl);
  container.find(PAGINATION_CONTAINER_SELECTOR).remove();

  // IMPORTANT: Walk & extract images BEFORE stripSourceLinksInCheerio() unwraps <a> tags,
  // so images wrapped in links to other articles are properly skipped!
  const structuredBlocks: ArticleBlock[] = [];
  const seenInlineImageKeys = new Set<string>();
  const extractedRecipeNodes = new Set<unknown>();
  let lastBlockSignature = '';
  let extractedPluginRecipe = false;

  const pushUniqueBlock = (block: ArticleBlock) => {
    let normalizedBlock = block;
    if (block.type === 'source') {
      return;
    }
    if (block.type === 'ul' || block.type === 'ol') {
      const cleanedItems = (block.items ?? [])
        .map((item) => stripSourceUrlsFromText(item, pageUrl))
        .filter((item) => item.length > 0 && !isPaginationText(item) && !isSourceAttributionText(item));
      if (cleanedItems.length === 0) return;
      normalizedBlock = { ...block, items: cleanedItems };
    } else if (block.type !== 'img' && block.text) {
      const cleanedText = stripSourceUrlsFromText(block.text, pageUrl);
      if (!cleanedText || isPaginationText(cleanedText) || isSourceAttributionText(cleanedText)) {
        return;
      }
      normalizedBlock = { ...block, text: cleanedText };
    }

    const sig =
      normalizedBlock.type === 'ul' || normalizedBlock.type === 'ol'
        ? `${normalizedBlock.type}:${(normalizedBlock.items ?? []).join('|')}`
        : normalizedBlock.type === 'img'
        ? `img:${getCanonicalImageKey(normalizedBlock.imageUrl ?? '')}`
        : `${normalizedBlock.type}:${normalizedBlock.text ?? ''}`;

    if (sig === lastBlockSignature) return;
    lastBlockSignature = sig;
    structuredBlocks.push(normalizedBlock);
  };

  const pushInlineImageBlock = (
    resolved: { url: string; alt: string; estimatedSize: number },
    caption?: string,
    skipBlockEmit = false
  ) => {
    const finalUrl = pushImage(resolved.url, resolved.alt, 'content', resolved.estimatedSize, caption);
    if (!finalUrl) return;
    const key = getCanonicalImageKey(finalUrl);
    if (!skipBlockEmit && !seenInlineImageKeys.has(key)) {
      seenInlineImageKeys.add(key);
      pushUniqueBlock({
        type: 'img',
        imageUrl: finalUrl,
        alt: resolved.alt,
        caption,
      });
    }
  };

  const walkElement = ($el: ReturnType<cheerio.CheerioAPI>) => {
    const rawNode = $el.get(0);
    if (!rawNode) return;
    if (isHiddenElement($el)) return;
    const tag = String($el.prop('tagName') ?? '').toLowerCase();
    if (!tag) return;

    if (
      tag === 'script' ||
      tag === 'style' ||
      tag === 'noscript' ||
      tag === 'iframe' ||
      tag === 'svg' ||
      tag === 'button' ||
      tag === 'nav' ||
      tag === 'footer' ||
      tag === 'aside' ||
      tag === 'form' ||
      tag === 'header'
    ) {
      return;
    }

    // Dedicated recipe plugin card extraction (WPRM, Tasty, Mediavine Create)
    if ($el.is(RECIPE_PLUGIN_CARD_SELECTOR)) {
      if (extractedRecipeNodes.has(rawNode)) return;
      extractedRecipeNodes.add(rawNode);
      const recipeBlocks = extractRecipePluginBlocks($, $el, pageUrl, title, (resolved, cap) => {
        const finalUrl = pushImage(resolved.url, resolved.alt, 'content', resolved.estimatedSize, cap);
        if (finalUrl) seenInlineImageKeys.add(getCanonicalImageKey(finalUrl));
      });
      if (recipeBlocks.length > 0) {
        extractedPluginRecipe = true;
        for (const rb of recipeBlocks) {
          pushUniqueBlock(rb);
        }
        return;
      }
    }

    if (tag === 'h1') {
      const text = $el.text().replace(/\s+/g, ' ').trim();
      if (!text || text.length < 2) return;
      if (text.toLowerCase() === title.trim().toLowerCase()) return;
      pushUniqueBlock({ type: 'h2', text });
      return;
    }

    if (tag === 'h2') {
      const text = $el.text().replace(/\s+/g, ' ').trim();
      if (text.length >= 2) {
        pushUniqueBlock({ type: 'h2', text });
      }
      return;
    }

    if (tag === 'h3' || tag === 'h4') {
      const text = $el.text().replace(/\s+/g, ' ').trim();
      if (text.length >= 2) {
        pushUniqueBlock({ type: 'h3', text });
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const listType = tag;
      const directLis = $el.children('li').toArray();
      const liNodes = directLis.length > 0 ? directLis : $el.find('li').toArray();
      const items: string[] = [];
      const stepImages: Array<{ url: string; alt: string; estimatedSize: number }> = [];

      for (const li of liNodes) {
        const $li = $(li);
        $li.find('img').each((_, imgEl) => {
          const resolved = resolveContentImage($, $(imgEl), pageUrl, title);
          if (resolved) stepImages.push(resolved);
        });
        const itemText = extractSpacedText($, $li);
        if (itemText) items.push(itemText);
      }

      if (items.length > 0) {
        pushUniqueBlock({ type: listType, items });
      }
      for (const img of stepImages) {
        pushInlineImageBlock(img);
      }
      return;
    }

    if (tag === 'figure') {
      const caption = $el.find('figcaption').first().text().replace(/\s+/g, ' ').trim() || undefined;
      $el.find('img').each((_, imgEl) => {
        const resolved = resolveContentImage($, $(imgEl), pageUrl, title);
        if (resolved) {
          pushInlineImageBlock(resolved, caption);
        }
      });
      return;
    }

    if (tag === 'picture') {
      const $picImg = $el.find('img').first();
      if ($picImg.length) {
        const resolved = resolveContentImage($, $picImg, pageUrl, title);
        if (resolved) {
          pushInlineImageBlock(resolved);
        }
      }
      return;
    }

    if (tag === 'img') {
      const resolved = resolveContentImage($, $el, pageUrl, title);
      if (resolved) {
        pushInlineImageBlock(resolved);
      }
      return;
    }

    if (tag === 'p' || tag === 'blockquote') {
      $el.find('img').each((_, imgEl) => {
        const resolved = resolveContentImage($, $(imgEl), pageUrl, title);
        if (resolved) {
          pushInlineImageBlock(resolved);
        }
      });
      const text = $el.text().replace(/\s+/g, ' ').trim();
      if (text.length >= 2) {
        pushUniqueBlock({ type: 'p', text });
      }
      return;
    }

    const hasBlockChildren =
      $el.find('h1, h2, h3, h4, p, ul, ol, figure, picture, img, blockquote, div, section, article').length > 0;

    if (hasBlockChildren) {
      $el.children().each((_, child) => {
        walkElement($(child));
      });
      return;
    }

    const text = $el.text().replace(/\s+/g, ' ').trim();
    if (text.length >= 12) {
      pushUniqueBlock({ type: 'p', text });
    }
  };

  container.children().each((_, child) => {
    walkElement($(child));
  });

  // Check if a recipe plugin card exists inside the same <article> sibling wrapper
  // (e.g. rendered right after .entry-content), ignoring anything in noise/related/sidebar/footer
  const $articleRoot = container.closest('article');
  const recipeSearchScope = $articleRoot.length ? $articleRoot : container;
  recipeSearchScope.find(RECIPE_PLUGIN_CARD_SELECTOR).each((_, cardEl) => {
    if (extractedRecipeNodes.has(cardEl)) return;
    const $card = $(cardEl);
    if ($card.closest(NON_ARTICLE_ANCESTOR_FOR_FEATURED).length > 0) return;
    if ($card.parents(RECIPE_PLUGIN_CARD_SELECTOR).toArray().some((p) => extractedRecipeNodes.has(p))) {
      return;
    }
    extractedRecipeNodes.add(cardEl);
    const recipeBlocks = extractRecipePluginBlocks($, $card, pageUrl, title, (resolved, cap) => {
      const finalUrl = pushImage(resolved.url, resolved.alt, 'content', resolved.estimatedSize, cap);
      if (finalUrl) seenInlineImageKeys.add(getCanonicalImageKey(finalUrl));
    });
    if (recipeBlocks.length > 0) {
      extractedPluginRecipe = true;
      for (const rb of recipeBlocks) {
        pushUniqueBlock(rb);
      }
    }
  });

  // Strip source links AFTER image extraction so cross-article <a> checks already ran
  stripSourceLinksInCheerio($, container, pageUrl);

  const paragraphs: string[] = [];
  if (structuredRecipe) {
    paragraphs.push(structuredRecipe.textSummary);
  }
  const seenParagraphs = new Set<string>();

  container.find('h1, h2, h3, h4, p, li, blockquote').each((_, el) => {
    const $el = $(el);
    if ($el.closest(PAGINATION_CONTAINER_SELECTOR).length > 0) return;
    const tag = el.tagName?.toLowerCase() ?? 'p';
    const rawText = $el.text().replace(/\s+/g, ' ').trim();
    const text = stripSourceUrlsFromText(rawText, pageUrl);
    if (text.length < 10 && !tag.startsWith('h') && tag !== 'li') return;
    if (text.length < 3) return;
    if (isPaginationText(text) || isSourceAttributionText(text)) return;
    if (!seenParagraphs.has(text)) {
      seenParagraphs.add(text);
      paragraphs.push(tag.startsWith('h') ? `[${tag.toUpperCase()}] ${text}` : text);
    }
  });

  if (paragraphs.length === 0) {
    const fallbackText = stripSourceUrlsFromText(container.text().replace(/\s+/g, ' ').trim(), pageUrl);
    if (fallbackText.length > 20 && !isPaginationText(fallbackText) && !isSourceAttributionText(fallbackText)) {
      paragraphs.push(fallbackText);
    }
  }

  if (structuredBlocks.filter((b) => b.type !== 'img').length === 0 && paragraphs.length > 0) {
    for (const p of paragraphs) {
      if (p.startsWith('[STRUCTURED RECIPE DATA')) continue;
      if (p.startsWith('[H2] ')) {
        structuredBlocks.push({ type: 'h2', text: p.slice(5).trim() });
      } else if (p.startsWith('[H3] ') || p.startsWith('[H4] ')) {
        structuredBlocks.push({ type: 'h3', text: p.slice(5).trim() });
      } else if (!p.startsWith('[H1] ')) {
        structuredBlocks.push({ type: 'p', text: p });
      }
    }
  }

  const detectedHtmlRecipe = markRecipeKeepTogether(structuredBlocks);

  if (!extractedPluginRecipe && !detectedHtmlRecipe && structuredRecipe && structuredRecipe.blocks.length > 0) {
    for (const rb of structuredRecipe.blocks) {
      structuredBlocks.push(rb);
    }
  }

  const hasRecipeData = Boolean(structuredRecipe) || extractedPluginRecipe || detectedHtmlRecipe;

  return {
    title,
    description,
    paragraphs,
    structuredBlocks,
    hasRecipeData,
    images,
    nextPageUrl,
  };
}

function countWordsInBlocks(blocks: ArticleBlock[]): number {
  let words = 0;
  for (const b of blocks) {
    if (b.type === 'img' || b.type === 'source') continue;
    const text = b.type === 'ul' || b.type === 'ol' ? (b.items ?? []).join(' ') : b.text ?? '';
    const trimmed = text.trim();
    if (trimmed) {
      words += trimmed.split(/\s+/).filter(Boolean).length;
    }
  }
  return words;
}

export async function scrapeArticle(inputUrl: string): Promise<ScrapedArticle> {
  const decoded = decodeSourceUrl(inputUrl);
  const visited = new Set<string>();
  const allParagraphs: string[] = [];
  const allStructuredBlocks: ArticleBlock[] = [];
  const allImages: ScrapedImage[] = [];
  const imageIndexByKey = new Map<string, number>();

  let currentUrl: string | null = decoded.resolvedUrl;
  let firstPageUrl: URL | null = null;
  let mainTitle = '';
  let mainDescription = '';
  let hasRecipeData = false;
  let pagesFetched = 0;

  while (currentUrl && pagesFetched < 15 && !visited.has(currentUrl)) {
    visited.add(currentUrl);
    const { response, finalUrl } = await safeFetch(currentUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9,cs;q=0.8',
      },
      timeoutMs: 20000,
    });

    if (!response.ok) {
      if (pagesFetched === 0) {
        throw new Error(`Could not fetch the article (website returned HTTP ${response.status}).`);
      }
      break;
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) {
      if (pagesFetched === 0) {
        throw new Error('The URL did not return a readable HTML article page.');
      }
      break;
    }

    let finalParsed: URL | null = null;
    try {
      finalParsed = new URL(finalUrl);
    } catch {
      finalParsed = null;
    }

    // Safety guard: if a pagination link redirected to a different article, stop immediately
    if (pagesFetched > 0 && firstPageUrl && finalParsed && !isSameArticleUrl(firstPageUrl, finalParsed)) {
      break;
    }

    const html = await response.text();
    let currentPageNum = pagesFetched + 1;
    if (finalParsed) {
      currentPageNum = getCurrentPageNumber(finalParsed, pagesFetched + 1);
    }

    const isFirstPage = pagesFetched === 0;
    const extracted = extractPageData(html, finalUrl, currentPageNum, isFirstPage);

    if (isFirstPage) {
      firstPageUrl = finalParsed;
      mainTitle = extracted.title;
      mainDescription = extracted.description;
    }

    if (extracted.hasRecipeData) {
      hasRecipeData = true;
    }

    for (const p of extracted.paragraphs) {
      if (!allParagraphs.includes(p)) {
        allParagraphs.push(p);
      }
    }

    for (const block of extracted.structuredBlocks) {
      allStructuredBlocks.push(block);
    }

    for (const img of extracted.images) {
      const key = getCanonicalImageKey(img.url);
      const existingIdx = imageIndexByKey.get(key);
      if (existingIdx !== undefined) {
        const existing = allImages[existingIdx];
        if (img.estimatedSize > existing.estimatedSize) {
          existing.url = img.url;
          existing.estimatedSize = img.estimatedSize;
        }
        if (img.sourceOrigin === 'og' || img.sourceOrigin === 'featured') {
          existing.sourceOrigin = img.sourceOrigin;
          existing.isFeatured = true;
        }
        continue;
      }
      if (allImages.length < 50) {
        imageIndexByKey.set(key, allImages.length);
        allImages.push({ ...img });
      }
    }

    pagesFetched += 1;
    currentUrl =
      extracted.nextPageUrl && !visited.has(extracted.nextPageUrl)
        ? extracted.nextPageUrl
        : null;
  }

  // Pick featured image: og:image first, then WP featured image, then twitter:image, then largest/first content image
  if (allImages.length > 0) {
    let featuredIdx = allImages.findIndex((img) => img.sourceOrigin === 'og');
    if (featuredIdx === -1) {
      featuredIdx = allImages.findIndex((img) => img.sourceOrigin === 'featured');
    }
    if (featuredIdx === -1) {
      featuredIdx = allImages.findIndex((img) => img.sourceOrigin === 'twitter');
    }
    if (featuredIdx === -1) {
      let maxScore = -1;
      allImages.forEach((img, idx) => {
        if (img.estimatedSize > maxScore) {
          maxScore = img.estimatedSize;
          featuredIdx = idx;
        }
      });
      if (featuredIdx === -1) featuredIdx = 0;
    }
    allImages.forEach((img, idx) => {
      img.isFeatured = idx === featuredIdx;
    });
  }

  const textContent = allParagraphs.join('\n\n').trim();
  const blockWords = countWordsInBlocks(allStructuredBlocks);
  const textWords = textContent ? textContent.split(/\s+/).filter(Boolean).length : 0;
  const wordCount = blockWords > 0 ? blockWords : textWords;

  if (textContent.length < 20 && wordCount === 0) {
    throw new Error(
      'Unable to extract readable article text from that URL. The site may block automated reading or require JavaScript rendering.'
    );
  }

  return {
    originalUrl: decoded.originalUrl,
    resolvedUrl: decoded.resolvedUrl,
    wasFacebookRedirect: decoded.wasFacebookRedirect,
    title: mainTitle,
    description: mainDescription,
    textContent: textContent.slice(0, 28000),
    wordCount,
    extractionIncomplete: wordCount < 200,
    structuredBlocks: allStructuredBlocks,
    hasRecipeData,
    pagesFetched,
    images: allImages,
  };
}
