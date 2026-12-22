-- ============================================================================
-- Account deactivation (platform access)
--
-- Adds profiles.is_deactivated and an admin-only RPC to toggle it. A deactivated
-- account still exists (menus, orders and billing are untouched) but the owner
-- cannot sign in to the platform: index.html shows an "account suspended" notice
-- and deactivationGuard.js closes any open session.
--
-- This is NOT profiles.is_suspended (billing: hides the public menu/ordering
-- widget while the owner can still enter) and NOT session_revoked_at (closes the
-- current session only). Run once in the Supabase SQL editor; it is idempotent.
-- ============================================================================

ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_deactivated BOOLEAN DEFAULT false;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ;

-- Users can update their own profile row, so the flag must be protected: only
-- ADMIN / SUPERADMIN / DEVELOPER (or the service role) may change it.
CREATE OR REPLACE FUNCTION public.mt_protect_account_deactivation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    caller_role TEXT;
BEGIN
    IF auth.uid() IS NOT NULL
       AND (NEW.is_deactivated IS DISTINCT FROM OLD.is_deactivated
            OR NEW.deactivated_at IS DISTINCT FROM OLD.deactivated_at) THEN
        SELECT UPPER(TRIM(COALESCE(role, '')))
          INTO caller_role
          FROM public.profiles
         WHERE id = auth.uid();

        IF COALESCE(caller_role, '') NOT IN ('ADMIN', 'SUPERADMIN', 'DEVELOPER') THEN
            NEW.is_deactivated := OLD.is_deactivated;
            NEW.deactivated_at := OLD.deactivated_at;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS mt_protect_account_deactivation ON public.profiles;
CREATE TRIGGER mt_protect_account_deactivation
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.mt_protect_account_deactivation();

REVOKE EXECUTE ON FUNCTION public.mt_protect_account_deactivation() FROM PUBLIC, anon, authenticated;

-- Admin-only toggle used by adminCustomer.html.
CREATE OR REPLACE FUNCTION public.mt_set_account_deactivation(target_user_id UUID, deactivate BOOLEAN)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    caller_role TEXT;
    target_role TEXT;
    wants_off   BOOLEAN := COALESCE(deactivate, false);
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Not authenticated';
    END IF;

    SELECT UPPER(TRIM(COALESCE(role, '')))
      INTO caller_role
      FROM public.profiles
     WHERE id = auth.uid();

    IF COALESCE(caller_role, '') NOT IN ('ADMIN', 'SUPERADMIN') THEN
        RAISE EXCEPTION 'Only ADMIN or SUPERADMIN can change the account status';
    END IF;

    IF target_user_id = auth.uid() THEN
        RAISE EXCEPTION 'You cannot deactivate your own account';
    END IF;

    SELECT UPPER(TRIM(COALESCE(role, '')))
      INTO target_role
      FROM public.profiles
     WHERE id = target_user_id;

    IF target_role IS NULL THEN
        RAISE EXCEPTION 'User not found';
    END IF;

    IF target_role = 'SUPERADMIN' AND caller_role <> 'SUPERADMIN' THEN
        RAISE EXCEPTION 'Only a SUPERADMIN can change another SUPERADMIN';
    END IF;

    UPDATE public.profiles
       SET is_deactivated = wants_off,
           deactivated_at = CASE WHEN wants_off THEN now() ELSE NULL END
     WHERE id = target_user_id;

    -- Close the open session right away. The column belongs to the
    -- activity/presence migration, so skip it when that migration is missing.
    IF wants_off AND EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'profiles'
           AND column_name = 'session_revoked_at'
    ) THEN
        EXECUTE 'UPDATE public.profiles SET session_revoked_at = now() WHERE id = $1'
           USING target_user_id;
    END IF;

    RETURN jsonb_build_object('user_id', target_user_id, 'is_deactivated', wants_off);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mt_set_account_deactivation(UUID, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mt_set_account_deactivation(UUID, BOOLEAN) TO authenticated;
