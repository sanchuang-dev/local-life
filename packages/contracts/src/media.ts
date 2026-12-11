import { z } from 'zod'

/**
 * Shared boundary for browser-visible remote images.
 *
 * The repository has no binary upload pipeline: the admin forms store an
 * absolute URL to artwork that already lives on an existing CDN/image host.
 * Accepting only `http(s)` keeps `javascript:`/`data:` payloads out of `<img
 * src>` and out of WeChat JS-SDK image parameters.
 */
export const REMOTE_IMAGE_URL_MAX_LENGTH = 2048

/**
 * Implemented as an anchored regex (rather than `new URL`) because this package
 * is also type-checked without the DOM/Node `URL` global. Anything that is not
 * http(s) cannot match.
 */
const HTTP_IMAGE_URL_PATTERN = /^https?:\/\/[^\s/?#]+(?:[/?#][^\s]*)?$/iu

export const remoteHttpImageUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(REMOTE_IMAGE_URL_MAX_LENGTH)
  .refine(
    (value) => HTTP_IMAGE_URL_PATTERN.test(value),
    'image URL must be an absolute http(s) URL',
  )

export type RemoteImageUrl = z.infer<typeof remoteHttpImageUrlSchema>
