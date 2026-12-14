import type { ReceiptImage } from '../store/useSplitStore'
import type { Receipt } from '../types'
import { postReceiptsApi } from './receiptsApi'

export async function scanReceipt(images: ReceiptImage[]): Promise<Receipt & { title_en?: string }> {
  const res = await postReceiptsApi('receipt-scan', '/receipt/scan', {
    images: images.map(img => ({ data: img.base64, media_type: img.mediaType })),
  })
  if (!res.ok) throw new Error(await res.text())
  return res.json() as Promise<Receipt & { title_en?: string }>
}
