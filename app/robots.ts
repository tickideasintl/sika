import { MetadataRoute } from 'next'
import { DEFAULT_PUBLIC_URL, getPublicUrl } from '@/lib/public-url'

export const dynamic = 'force-dynamic'

export default function robots(): MetadataRoute.Robots {
  const baseUrl = (getPublicUrl() ?? DEFAULT_PUBLIC_URL).replace(/\/$/, '')
  
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: [
          '/api/',
          '/dashboard/',
          '/auth/callback',
        ],
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
  }
}
