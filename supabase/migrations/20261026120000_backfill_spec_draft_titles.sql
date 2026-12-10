-- Spec drafts used to be saved with the spec draft's id as their title, which showed up as a
-- raw id in share text, final scores, and vote pages. Replace those titles with the spec draft's name.
UPDATE public.drafts d
SET title = sd.name
FROM public.spec_drafts sd
WHERE d.theme = 'spec-draft'
  AND d.option = sd.id::text
  AND (d.title IS NULL OR d.title = '' OR d.title = d.option)
  AND sd.name IS NOT NULL
  AND sd.name <> '';
