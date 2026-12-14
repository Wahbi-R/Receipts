-- Applied 2026-12-14 after the site, WabWay (rpc/get_split) and the Pages link-preview
-- middleware (rpc/split_preview) moved off direct reads.
--
-- Before this, anyone with the anon key can list every split and every receipt photo
-- folder. After this, a split is only readable by its link id (functions/RPCs),
-- and photos only by their exact public URL.
drop policy if exists "public read" on public.receipt_splits;
drop policy if exists "anon read receipt images" on storage.objects;
