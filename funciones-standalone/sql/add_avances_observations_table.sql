-- ====================================================================
-- MENUTECH AVANCES OBSERVATIONS (private bug notes)
-- Run this in the Supabase SQL Editor to enable "Observaciones" in
-- funciones.html.
--
-- They are stored outside public.avances on purpose: that table has a
-- public SELECT policy, so anything inside its media JSON can be read by
-- anonymous visitors. This table is readable by every authenticated user
-- (so everyone can see the annotations in the viewer) but only
-- admin / superadmin / developer can create, edit or delete them.
--
-- A row holds every observation and arrow drawn on one media file of one
-- item (item_id can be a function id or a subfunction id).
-- ====================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS public.avances_observations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    -- avances.id for top-level functions, or the id stored in subfunctions JSON
    item_id TEXT NOT NULL,
    -- Stable media identity (Cloudinary URL). Survives media reordering.
    media_url TEXT NOT NULL,
    media_type TEXT NOT NULL DEFAULT 'image',
    -- [{ id, text, x, y }]
    observations JSONB NOT NULL DEFAULT '[]'::jsonb,
    -- [{ tool, color, w, pts: [{x,y}] }] (arrows / text boxes)
    strokes JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW(),
    CONSTRAINT avances_observations_item_media_unique UNIQUE (item_id, media_url)
);

CREATE INDEX IF NOT EXISTS idx_avances_observations_item_id
    ON public.avances_observations (item_id);

ALTER TABLE public.avances_observations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Privileged can view avances observations" ON public.avances_observations;
DROP POLICY IF EXISTS "Authenticated can view avances observations" ON public.avances_observations;
DROP POLICY IF EXISTS "Privileged can insert avances observations" ON public.avances_observations;
DROP POLICY IF EXISTS "Privileged can update avances observations" ON public.avances_observations;
DROP POLICY IF EXISTS "Privileged can delete avances observations" ON public.avances_observations;

-- Everyone logged in can SEE the annotations on the images.
CREATE POLICY "Authenticated can view avances observations"
    ON public.avances_observations FOR SELECT
    TO authenticated
    USING (true);

CREATE POLICY "Privileged can insert avances observations"
    ON public.avances_observations FOR INSERT
    TO authenticated
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = auth.uid()
            AND LOWER(TRIM(role)) IN ('admin', 'superadmin', 'developer')
        )
    );

CREATE POLICY "Privileged can update avances observations"
    ON public.avances_observations FOR UPDATE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = auth.uid()
            AND LOWER(TRIM(role)) IN ('admin', 'superadmin', 'developer')
        )
    )
    WITH CHECK (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = auth.uid()
            AND LOWER(TRIM(role)) IN ('admin', 'superadmin', 'developer')
        )
    );

CREATE POLICY "Privileged can delete avances observations"
    ON public.avances_observations FOR DELETE
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM public.profiles
            WHERE id = auth.uid()
            AND LOWER(TRIM(role)) IN ('admin', 'superadmin', 'developer')
        )
    );
