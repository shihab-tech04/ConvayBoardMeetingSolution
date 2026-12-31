ALTER TABLE public.convay_permissions
  ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.convay_permissions'::regclass
      AND conname = 'convay_permissions_description_length'
  ) THEN
    ALTER TABLE public.convay_permissions
      ADD CONSTRAINT convay_permissions_description_length
      CHECK (length(description) <= 1000);
  END IF;
END;
$$;
