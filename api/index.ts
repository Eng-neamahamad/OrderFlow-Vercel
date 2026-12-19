import type { IncomingMessage, ServerResponse } from 'node:http'
import { createApp } from '../server.ts'
import { initRemoteStore } from '../server/store.ts'

// Disable Vercel's default body parser so Express preserves rawBody for
// Meta WhatsApp HMAC signature verification and multer handles Excel uploads.
export const config = {
  api: {
    bodyParser: false,
  },
}

let appPromise: Promise<ReturnType<typeof createApp>> | null = null

function getApp() {
  if (!appPromise) {
    appPromise = (async () => {
      await initRemoteStore()
      return createApp()
    })()
  }
  return appPromise
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const app = await getApp()
  return app(req as Parameters<typeof app>[0], res as Parameters<typeof app>[1])
}
