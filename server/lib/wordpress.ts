import type { ArticleImage, WordPressCapabilities, WordPressSite } from '../types.ts';
import { safeFetch } from './ssrf.ts';

export class WordPressHttpError extends Error {
  status: number;
  siteName: string;
  wpCode?: string;
  responseBody?: string;

  constructor(message: string, status: number, siteName: string, wpCode?: string, responseBody?: string) {
    super(message);
    this.name = 'WordPressHttpError';
    this.status = status;
    this.siteName = siteName;
    this.wpCode = wpCode;
    this.responseBody = responseBody;
  }
}

export function normalizeSiteUrl(rawUrl: string): string {
  let trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'https:';
  }
  const cleanPath = parsed.pathname
    .replace(/\/+$/, '')
    .replace(/\/(wp-admin|wp-login\.php|wp-json(?:\/.*)?)$/i, '');
  return parsed.origin + cleanPath;
}

export function buildAuthHeader(username: string, appPassword: string): string {
  const cleanUser = username.trim();
  const cleanPass = appPassword.trim();
  const token = Buffer.from(`${cleanUser}:${cleanPass}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

export function formatMaskedAuthHeader(username: string, appPassword: string): string {
  const cleanUser = username.trim();
  const cleanPass = appPassword.trim();
  const token = Buffer.from(`${cleanUser}:${cleanPass}`, 'utf8').toString('base64');
  const maskedToken =
    token.length > 12 ? `${token.slice(0, 6)}...${token.slice(-4)}` : '***';
  const maskedPass =
    cleanPass.length > 4
      ? `${cleanPass.slice(0, 2)}${'*'.repeat(Math.min(12, Math.max(4, cleanPass.length - 4)))}${cleanPass.slice(-2)}`
      : '****';
  return `Authorization: Basic ${maskedToken} [base64("${cleanUser}:${maskedPass}"), passLen=${cleanPass.length}]`;
}

function parseWpErrorBody(text: string): { code?: string; message?: string } {
  try {
    const parsed = JSON.parse(text) as { code?: unknown; message?: unknown };
    return {
      code: typeof parsed.code === 'string' ? parsed.code : undefined,
      message: typeof parsed.message === 'string' ? parsed.message : undefined,
    };
  } catch {
    return {};
  }
}

export function formatWordPressHttpError(params: {
  siteName: string;
  baseUrl: string;
  status: number;
  responseText: string;
  action: 'connecting to site' | 'uploading media' | 'creating post';
}): string {
  const { siteName, baseUrl, status, responseText, action } = params;
  const parsed = parseWpErrorBody(responseText);
  const wpCode = parsed.code;
  const wpMsg = parsed.message || responseText.replace(/\s+/g, ' ').trim().slice(0, 220);
  const host = (() => {
    try {
      return new URL(baseUrl).hostname;
    } catch {
      return baseUrl;
    }
  })();

  const label = siteName ? `"${siteName}" (${host})` : host;

  if (status === 401) {
    return (
      `Site ${label} failed while ${action} (HTTP 401${wpCode ? ` · ${wpCode}` : ''}): ${wpMsg || 'Unauthorized'}. ` +
      `Likely causes: (1) Application Password is expired, revoked, or mistyped, (2) email/display name was entered instead of the WordPress login username, ` +
      `(3) server/Apache/LiteSpeed/.htaccess is stripping the Authorization header (add CGIPassAuth On / SetEnvIf Authorization), or (4) an HTTP→HTTPS / www redirect dropped credentials.`
    );
  }

  if (status === 403) {
    return (
      `Site ${label} blocked ${action} (HTTP 403${wpCode ? ` · ${wpCode}` : ''}): ${wpMsg || 'Forbidden'}. ` +
      `Likely causes: (1) WordPress user role lacks edit_posts/publish_posts permission (must be Author, Editor, or Administrator), ` +
      `(2) a security plugin (Wordfence, Solid Security, Disable REST API) or WAF is blocking POST /wp-json/wp/v2/posts, or (3) Application Passwords are disabled.`
    );
  }

  if (status === 404) {
    return `Site ${label} returned HTTP 404 while ${action}: WordPress REST API (/wp-json/wp/v2) was not found. Check WordPress Permalinks and Site URL.`;
  }

  return `Site ${label} failed while ${action} (HTTP ${status}${wpCode ? ` · ${wpCode}` : ''}): ${wpMsg || 'Request rejected'}`;
}

export interface WordPressConnectionResult {
  ok: boolean;
  message: string;
  wpUser?: string;
  roles?: string[];
  capabilities?: WordPressCapabilities;
  canonicalUrl?: string;
  redirectedFrom?: string;
  httpStatus?: number;
  endpoint?: string;
  responseBody?: string;
  authHeaderMasked?: string;
}

const PUBLISH_CAPABLE_ROLES = new Set(['administrator', 'editor', 'author']);

export async function testWordPressConnection(site: {
  name?: string;
  url: string;
  username: string;
  appPassword: string;
}): Promise<WordPressConnectionResult> {
  const siteName = site.name?.trim() || '';
  const authHeader = buildAuthHeader(site.username, site.appPassword);
  const authHeaderMasked = formatMaskedAuthHeader(site.username, site.appPassword);

  try {
    const baseUrl = normalizeSiteUrl(site.url);
    const endpoint = `${baseUrl}/wp-json/wp/v2/users/me?context=edit`;

    console.info(`[WP Auth] GET ${endpoint} | site="${siteName || baseUrl}" | ${authHeaderMasked}`);

    const { response, finalUrl } = await safeFetch(endpoint, {
      method: 'GET',
      headers: {
        Authorization: authHeader,
        Accept: 'application/json',
      },
      timeoutMs: 15000,
    });

    const canonicalUrl = finalUrl.replace(/\/wp-json\/wp\/v2\/users\/me(?:\?.*)?$/i, '').replace(/\/+$/, '');
    const redirectedFrom = canonicalUrl !== baseUrl ? baseUrl : undefined;
    const rawBody = await response.text().catch(() => '');
    const responseBody = rawBody.slice(0, 1200);

    if (!response.ok) {
      return {
        ok: false,
        httpStatus: response.status,
        endpoint: finalUrl,
        responseBody,
        authHeaderMasked,
        canonicalUrl,
        redirectedFrom,
        message: formatWordPressHttpError({
          siteName,
          baseUrl: canonicalUrl || baseUrl,
          status: response.status,
          responseText: rawBody,
          action: 'connecting to site',
        }),
      };
    }

    const user = JSON.parse(rawBody) as {
      id?: number;
      name?: string;
      slug?: string;
      username?: string;
      roles?: string[];
      capabilities?: Record<string, boolean>;
      extra_capabilities?: Record<string, boolean>;
    };

    const displayName = user.username || user.name || user.slug || site.username.trim();
    const roles = Array.isArray(user.roles) ? user.roles.map((r) => String(r).toLowerCase()) : [];
    const mergedCaps: Record<string, boolean> = {
      ...(user.extra_capabilities ?? {}),
      ...(user.capabilities ?? {}),
    };
    const hasCapsObject = Object.keys(mergedCaps).length > 0;

    let editPosts = Boolean(mergedCaps.edit_posts || mergedCaps.create_posts);
    let publishPosts = Boolean(mergedCaps.publish_posts);
    const uploadFiles = Boolean(mergedCaps.upload_files);

    if (!hasCapsObject) {
      if (roles.length > 0) {
        editPosts = roles.some((r) => PUBLISH_CAPABLE_ROLES.has(r) || r === 'contributor');
        publishPosts = roles.some((r) => PUBLISH_CAPABLE_ROLES.has(r));
      } else {
        try {
          const { response: optRes } = await safeFetch(`${canonicalUrl}/wp-json/wp/v2/posts`, {
            method: 'OPTIONS',
            headers: {
              Authorization: authHeader,
              Accept: 'application/json',
            },
            timeoutMs: 10000,
          });
          const allowHeader = optRes.headers.get('allow') || optRes.headers.get('access-control-allow-methods') || '';
          const schemaText = await optRes.text().catch(() => '');
          const allowsPost =
            /\bPOST\b/i.test(allowHeader) || /"methods"\s*:\s*\[[^\]]*"POST"/i.test(schemaText);
          editPosts = allowsPost;
          publishPosts = allowsPost;
        } catch {
          // keep false
        }
      }
    }

    const capabilities: WordPressCapabilities = {
      editPosts,
      publishPosts,
      uploadFiles,
    };

    const roleNote = roles.length > 0 ? ` (role: ${roles.join(', ')})` : '';
    const redirectNote = redirectedFrom
      ? ` Note: ${redirectedFrom} redirects to ${canonicalUrl} — update the saved Site URL to ${canonicalUrl} so POST requests do not lose auth headers.`
      : '';

    if (!editPosts || !publishPosts) {
      const missing: string[] = [];
      if (!editPosts) missing.push('edit_posts');
      if (!publishPosts) missing.push('publish_posts');
      return {
        ok: false,
        wpUser: displayName,
        roles,
        capabilities,
        canonicalUrl,
        redirectedFrom,
        httpStatus: response.status,
        endpoint: finalUrl,
        responseBody,
        authHeaderMasked,
        message:
          `Authenticated on ${new URL(canonicalUrl).hostname} as "${displayName}"${roleNote}, ` +
          `but this user lacks required publishing capability (${missing.join(', ')}). ` +
          `In WordPress Admin → Users, change this user's role to Author, Editor, or Administrator.${redirectNote}`,
      };
    }

    const mediaNote = uploadFiles ? '' : ' (Warning: missing upload_files capability for images.)';
    return {
      ok: true,
      wpUser: displayName,
      roles,
      capabilities,
      canonicalUrl,
      redirectedFrom,
      httpStatus: response.status,
      endpoint: finalUrl,
      responseBody,
      authHeaderMasked,
      message: `Connected to ${new URL(canonicalUrl).hostname} as ${displayName}${roleNote} · edit_posts & publish_posts verified.${mediaNote}${redirectNote}`,
    };
  } catch (err) {
    return {
      ok: false,
      authHeaderMasked,
      message: err instanceof Error ? err.message : 'Unable to reach WordPress site.',
    };
  }
}

export async function resolveCanonicalWordPressBaseUrl(site: WordPressSite): Promise<{
  baseUrl: string;
  connection: WordPressConnectionResult;
}> {
  const fallbackBase = normalizeSiteUrl(site.url);
  const connection = await testWordPressConnection(site);
  return {
    baseUrl: connection.canonicalUrl || fallbackBase,
    connection,
  };
}

export async function uploadImageToWordPress(
  site: WordPressSite,
  image: ArticleImage,
  slugPrefix: string,
  index: number,
  canonicalBaseUrl?: string
): Promise<{ id: number; sourceUrl: string }> {
  const baseUrl = canonicalBaseUrl || normalizeSiteUrl(site.url);
  const authHeader = buildAuthHeader(site.username, site.appPassword);

  let contentType = 'image/jpeg';
  let buffer: Buffer;

  const dataUrlMatch = image.sourceUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif|avif));base64,([A-Za-z0-9+/=]+)$/i);
  if (dataUrlMatch) {
    contentType = dataUrlMatch[1].toLowerCase();
    buffer = Buffer.from(dataUrlMatch[2], 'base64');
  } else {
    const { response: imgRes } = await safeFetch(image.sourceUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; S7wariEditorial/1.0)',
        Accept: 'image/*,*/*;q=0.8',
      },
      timeoutMs: 20000,
    });

    if (!imgRes.ok) {
      throw new Error(`Image download failed (HTTP ${imgRes.status}).`);
    }

    contentType = (imgRes.headers.get('content-type') || 'image/jpeg').split(';')[0].trim().toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new Error(`Source did not return an image (${contentType}).`);
    }

    const arrayBuffer = await imgRes.arrayBuffer();
    buffer = Buffer.from(arrayBuffer);
  }

  if (buffer.byteLength === 0) {
    throw new Error('Image data was empty.');
  }
  if (buffer.byteLength > 10 * 1024 * 1024) {
    throw new Error('Image exceeds 10MB upload limit.');
  }

  const extMap: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
  };
  const ext = extMap[contentType] ?? 'jpg';
  const safeSlug = slugPrefix.replace(/[^a-z0-9-]/gi, '-').slice(0, 40) || 'article';
  const filename = `${safeSlug}-${index + 1}.${ext}`;

  const { response: uploadRes } = await safeFetch(`${baseUrl}/wp-json/wp/v2/media`, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Content-Type': contentType,
      Accept: 'application/json',
    },
    body: new Uint8Array(buffer),
    timeoutMs: 30000,
  });

  if (!uploadRes.ok) {
    const text = await uploadRes.text().catch(() => '');
    const parsed = parseWpErrorBody(text);
    throw new WordPressHttpError(
      formatWordPressHttpError({
        siteName: site.name,
        baseUrl,
        status: uploadRes.status,
        responseText: text,
        action: 'uploading media',
      }),
      uploadRes.status,
      site.name,
      parsed.code,
      text.slice(0, 1200)
    );
  }

  const uploaded = (await uploadRes.json()) as { id: number; source_url: string };

  if (image.alt) {
    try {
      await safeFetch(`${baseUrl}/wp-json/wp/v2/media/${uploaded.id}`, {
        method: 'POST',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ alt_text: image.alt }),
        timeoutMs: 10000,
      });
    } catch {
      // non-fatal
    }
  }

  return { id: uploaded.id, sourceUrl: uploaded.source_url };
}

async function resolveOrCreateTerm(
  site: WordPressSite,
  taxonomy: 'categories' | 'tags',
  name: string,
  canonicalBaseUrl?: string
): Promise<number | null> {
  const cleanName = name.trim();
  if (!cleanName) return null;
  const baseUrl = canonicalBaseUrl || normalizeSiteUrl(site.url);
  const authHeader = buildAuthHeader(site.username, site.appPassword);

  try {
    const searchUrl = `${baseUrl}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(cleanName)}&per_page=5`;
    const { response: searchRes } = await safeFetch(searchUrl, {
      headers: { Authorization: authHeader, Accept: 'application/json' },
      timeoutMs: 10000,
    });
    if (searchRes.ok) {
      const items = (await searchRes.json()) as Array<{ id: number; name: string }>;
      const exact = items.find((item) => item.name.toLowerCase() === cleanName.toLowerCase());
      if (exact) return exact.id;
      if (items[0] && taxonomy === 'categories') return items[0].id;
    }

    const { response: createRes } = await safeFetch(`${baseUrl}/wp-json/wp/v2/${taxonomy}`, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ name: cleanName }),
      timeoutMs: 10000,
    });

    if (createRes.ok) {
      const created = (await createRes.json()) as { id: number };
      return created.id;
    }
  } catch {
    // non-fatal if user lacks term creation rights
  }
  return null;
}

export async function publishPostToWordPress(
  site: WordPressSite,
  params: {
    title: string;
    content: string;
    slug: string;
    excerpt: string;
    status: 'publish' | 'draft';
    featuredMediaId?: number;
    categoryName: string;
    tagNames: string[];
    canonicalBaseUrl?: string;
  }
): Promise<{ id: number; link: string; status: 'publish' | 'draft' }> {
  const baseUrl = params.canonicalBaseUrl || normalizeSiteUrl(site.url);
  const authHeader = buildAuthHeader(site.username, site.appPassword);

  const categoryId = await resolveOrCreateTerm(site, 'categories', params.categoryName, baseUrl);
  const tagIds: number[] = [];
  for (const tag of params.tagNames.slice(0, 6)) {
    const id = await resolveOrCreateTerm(site, 'tags', tag, baseUrl);
    if (id !== null) tagIds.push(id);
  }

  const bodyPayload: Record<string, unknown> = {
    title: params.title,
    content: params.content,
    slug: params.slug,
    excerpt: params.excerpt,
    status: params.status,
  };

  if (params.featuredMediaId) {
    bodyPayload.featured_media = params.featuredMediaId;
  }
  if (categoryId !== null) {
    bodyPayload.categories = [categoryId];
  }
  if (tagIds.length > 0) {
    bodyPayload.tags = tagIds;
  }

  const endpoint = `${baseUrl}/wp-json/wp/v2/posts`;
  console.info(`[WP Publish] POST ${endpoint} | site="${site.name}" | ${formatMaskedAuthHeader(site.username, site.appPassword)}`);

  const { response } = await safeFetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(bodyPayload),
    timeoutMs: 25000,
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    const parsed = parseWpErrorBody(errText);
    throw new WordPressHttpError(
      formatWordPressHttpError({
        siteName: site.name,
        baseUrl,
        status: response.status,
        responseText: errText,
        action: 'creating post',
      }),
      response.status,
      site.name,
      parsed.code,
      errText.slice(0, 1200)
    );
  }

  const created = (await response.json()) as { id: number; link: string; status: string };
  return {
    id: created.id,
    link: created.link,
    status: created.status === 'publish' ? 'publish' : 'draft',
  };
}
