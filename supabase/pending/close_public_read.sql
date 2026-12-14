-- Run ONLY after all three of these are live, or they stop loading splits:
--   1. the new receipts.wabble.ca (reads splits through the receipt-api function)
--   2. the WabWay app reading through rpc/get_split
--   3. the Cloudflare link-preview worker reading through rpc/split_preview
-- Then move this file into supabase/migrations/ and apply it.
--
-- Today anyone with the anon key can list every split and every receipt photo
-- folder. After this, a split is only readable by its link id (functions/RPCs),
-- and photos only by their exact public URL.
drop policy if exists "public read" on public.receipt_splits;
drop policy if exists "anon read receipt images" on storage.objects;
